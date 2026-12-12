import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { createServiceRoleSupabaseClient, getSupabaseServerConfig } from './supabaseServer.js';

export const ACCESS_COOKIE_NAME = 'rd_at';
export const REFRESH_COOKIE_NAME = 'rd_rt';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function safeDecodeHeaderFilename(rawHeader: unknown, fallback = 'submission.pdf'): string {
  if (typeof rawHeader !== 'string' || !rawHeader.trim()) return fallback;
  try {
    return decodeURIComponent(rawHeader.trim()).slice(0, 180) || fallback;
  } catch {
    return rawHeader.trim().slice(0, 180) || fallback;
  }
}

export function hashIdentifier(value: string): string {
  return crypto.createHash('sha256').update(value.trim().toLowerCase()).digest('hex').slice(0, 24);
}

/**
 * Resolves the trusted client IP without trusting arbitrary spoofed X-Forwarded-For chains.
 */
export function getTrustedClientIp(req: Request): string {
  if (process.env.VERCEL) {
    const vercelIp = req.headers['x-vercel-forwarded-for'];
    if (typeof vercelIp === 'string' && vercelIp.trim()) {
      return vercelIp.split(',')[0].trim();
    }
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function getAllowedOrigins(req?: Request): Set<string> {
  const allowed = new Set<string>();
  const candidates = [
    process.env.APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      allowed.add(new URL(raw.trim()).origin);
    } catch {
      // ignore malformed env URL
    }
  }
  if (req) {
    const host = req.headers.host;
    if (host) {
      const proto = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
      allowed.add(`${proto}://${host}`);
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }
  return allowed;
}

export function validateCallbackRedirectUrl(rawUrl: unknown, allowedOrigins: Set<string>): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  // Allow safe relative paths only (reject protocol-relative //evil.com or backslash bypass)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && allowedOrigins.has(parsed.origin)) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production');
}

export function setAuthCookies(
  req: Request,
  res: Response,
  accessToken: string,
  refreshToken: string,
  expiresInSeconds = 3600
): void {
  const secure = isHttpsRequest(req);
  const accessMaxAge = Math.max(60, Math.min(86400, expiresInSeconds));
  const refreshMaxAge = 60 * 60 * 24 * 7; // 7 days

  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: accessMaxAge * 1000,
  });

  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: refreshMaxAge * 1000,
  });
}

export function clearAuthCookies(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  for (const name of [ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME]) {
    res.clearCookie(name, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
    });
  }
}

export function correlationIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const correlationId =
    typeof incoming === 'string' && /^[A-Za-z0-9\-_]{8,64}$/.test(incoming.trim())
      ? incoming.trim()
      : crypto.randomUUID();
  (req as Request & { correlationId: string }).correlationId = correlationId;
  res.setHeader('X-Request-Id', correlationId);
  next();
}

export function getCorrelationId(req: Request): string {
  return (req as Request & { correlationId?: string }).correlationId || 'unknown';
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  const sbCfg = getSupabaseServerConfig();
  let sbOrigin = '';
  let sbWsOrigin = '';
  if (sbCfg?.url) {
    try {
      const parsed = new URL(sbCfg.url);
      sbOrigin = parsed.origin;
      sbWsOrigin = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
    } catch {
      // ignore invalid URL
    }
  }

  const isDev = process.env.NODE_ENV !== 'production';
  const connectSources = ["'self'", sbOrigin, sbWsOrigin, isDev ? 'ws:' : '', isDev ? 'wss:' : '']
    .filter(Boolean)
    .join(' ');
  const frameAndObjectSources = ["'self'", 'blob:', sbOrigin].filter(Boolean).join(' ');

  const csp = [
    "default-src 'self'",
    isDev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    `connect-src ${connectSources}`,
    `frame-src ${frameAndObjectSources}`,
    `object-src ${frameAndObjectSources}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  }
  next();
}

export function corsAndCsrfMiddleware(req: Request, res: Response, next: NextFunction): void {
  const allowedOrigins = getAllowedOrigins(req);
  const originHeader = req.headers.origin;

  if (typeof originHeader === 'string' && originHeader.trim()) {
    if (!allowedOrigins.has(originHeader.trim())) {
      void logSecurityEvent({
        req,
        eventType: 'cors_rejected',
        outcome: 'denied',
        detail: { method: req.method, path: req.path },
      });
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', originHeader.trim());
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-ReviewDesk-Client, X-ReviewDesk-Mode, X-Demo-User-Id, X-File-Name, X-File-Mime, X-Idempotency-Key'
    );
    res.append('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  // Enforce CSRF check on cookie-authenticated mutations
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
  if (isMutation) {
    const cookies = parseCookies(req);
    const hasAuthCookie = Boolean(cookies[ACCESS_COOKIE_NAME] || cookies[REFRESH_COOKIE_NAME]);
    const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));

    if (hasAuthCookie && !hasBearer) {
      const hasCustomHeader = req.headers['x-reviewdesk-client'] === '1';
      let originOk = true;
      if (typeof originHeader === 'string' && originHeader.trim()) {
        originOk = allowedOrigins.has(originHeader.trim());
      } else if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
        try {
          originOk = allowedOrigins.has(new URL(req.headers.referer.trim()).origin);
        } catch {
          originOk = false;
        }
      }
      if (!hasCustomHeader || !originOk) {
        void logSecurityEvent({
          req,
          eventType: 'csrf_rejected',
          outcome: 'denied',
          detail: { method: req.method, path: req.path },
        });
        res.status(403).json({ error: 'CSRF verification failed.' });
        return;
      }
    }
  }

  next();
}

export function sanitizeClientError(err: unknown, fallback = 'Operation could not be completed.'): string {
  if (process.env.NODE_ENV === 'production') {
    return fallback;
  }
  return err instanceof Error ? err.message : fallback;
}

const REDACTED_KEY_PATTERN = /(password|token|secret|key|authorization|cookie)/i;

function sanitizeDetail(detail?: Record<string, unknown>): Record<string, unknown> {
  if (!detail) return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail)) {
    if (REDACTED_KEY_PATTERN.test(k)) {
      clean[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      clean[k] = v.slice(0, 200);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      clean[k] = v;
    }
  }
  return clean;
}

export async function logSecurityEvent(params: {
  req?: Request;
  eventType: string;
  outcome: 'allowed' | 'denied' | 'error' | 'rate_limited';
  actorId?: string | null;
  actorRole?: string | null;
  targetId?: string | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  const correlationId = params.req ? getCorrelationId(params.req) : crypto.randomUUID();
  const ipHash = params.req ? hashIdentifier(getTrustedClientIp(params.req)) : null;
  const safeDetail = sanitizeDetail(params.detail);

  const entry = {
    ts: new Date().toISOString(),
    correlationId,
    eventType: params.eventType,
    outcome: params.outcome,
    actorId: params.actorId ?? null,
    actorRole: params.actorRole ?? null,
    targetId: params.targetId ?? null,
    ipHash,
    detail: safeDetail,
  };

  if (params.outcome === 'denied' || params.outcome === 'error' || params.outcome === 'rate_limited') {
    console.warn('[SECURITY_AUDIT]', JSON.stringify(entry));
  } else {
    console.info('[SECURITY_AUDIT]', JSON.stringify(entry));
  }

  const serviceSb = createServiceRoleSupabaseClient();
  if (serviceSb) {
    try {
      await serviceSb.from('security_audit_logs').insert({
        correlation_id: correlationId,
        event_type: params.eventType,
        actor_id: isValidUuid(params.actorId) ? params.actorId : null,
        actor_role: params.actorRole ?? null,
        target_id: params.targetId ?? null,
        ip_hash: ipHash,
        outcome: params.outcome,
        detail: safeDetail,
      });
    } catch {
      // Never throw from audit logging into the request path
    }
  }
}
