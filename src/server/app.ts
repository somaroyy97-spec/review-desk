import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { DemoStore } from './demoStore.js';
import {
  createRequestScopedSupabaseClient,
  createServiceRoleSupabaseClient,
  getSupabaseServerConfig,
  isSupabaseConfigured,
} from './supabaseServer.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  correlationIdMiddleware,
  corsAndCsrfMiddleware,
  getAllowedOrigins,
  getCorrelationId,
  getTrustedClientIp,
  hashIdentifier,
  isValidUuid,
  logSecurityEvent,
  parseCookies,
  safeDecodeHeaderFilename,
  sanitizeClientError,
  securityHeadersMiddleware,
  setAuthCookies,
  validateCallbackRedirectUrl,
} from './security.js';
import {
  applyRateLimitHeaders,
  clearRateLimit,
  consumeRateLimit,
  peekRateLimit,
  type RateLimitCategory,
} from './rateLimiter.js';
import {
  analyzeSubmissionSimilarity,
  extractTextFromPdfBuffer,
  inspectAndExtractZip,
  type ComparisonCorpusEntry,
  type TextDocumentChunk,
} from '../lib/similarity.js';
import {
  buildInstructorCsvReport,
  buildInstructorCsvRows,
  normalizeGradeInput,
} from '../lib/csvExport.js';
import {
  evaluateDeadline,
  sanitizeFilename,
  validateAssignmentPayload,
  validateReviewDecision,
  validateSubmissionFile,
} from '../lib/submissionRules.js';
import type {
  AcceptedFileType,
  LatePolicy,
  ReviewDecisionType,
  SimilarityReport,
  SubmissionRecord,
  UserProfile,
} from '../types/reviewDesk.js';

const MAX_STUDENT_STORAGE_BYTES = 100 * 1024 * 1024; // 100 MB per-student storage quota

// Ephemeral HMAC key for short-lived demo signed preview/download URLs
// On serverless (Vercel), derive a per-deployment secret so signed demo links verify across function instances.
const SIGNED_URL_SECRET =
  process.env.SIGNED_URL_SECRET ||
  (process.env.VERCEL
    ? crypto
        .createHash('sha256')
        .update(`review-desk-demo:${process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_PROJECT_PRODUCTION_URL || 'vercel'}`)
        .digest('hex')
    : crypto.randomBytes(32).toString('hex'));

function signFileToken(payload: { versionId: string; userId: string; mode: 'preview' | 'download'; exp: number }): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNED_URL_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyFileToken(token: string): { versionId: string; userId: string; mode: 'preview' | 'download'; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', SIGNED_URL_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      versionId: string;
      userId: string;
      mode: 'preview' | 'download';
      exp: number;
    };
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req);
  if (cookies[ACCESS_COOKIE_NAME]) {
    return cookies[ACCESS_COOKIE_NAME];
  }
  return null;
}

function isPublicDemoEnabled(): boolean {
  return process.env.DISABLE_PUBLIC_DEMO !== 'true';
}

function isDemoRequest(req: Request): boolean {
  if (!isSupabaseConfigured()) return true;
  if (!isPublicDemoEnabled()) return false;
  return req.headers['x-reviewdesk-mode'] === 'demo';
}

function resolveDemoActor(demoStore: DemoStore, req: Request): UserProfile | null {
  const userId = String(req.headers['x-demo-user-id'] || '').trim();
  if (!userId) return null;
  return demoStore.getUserById(userId) ?? null;
}

function extractDocumentsFromBuffer(fileExt: AcceptedFileType, filename: string, buffer: Buffer): {
  documents: TextDocumentChunk[];
  rejectedReason?: string;
} {
  if (fileExt === 'zip') {
    const res = inspectAndExtractZip(new Uint8Array(buffer));
    return { documents: res.documents, rejectedReason: res.rejectedReason };
  }
  return { documents: [{ filename, content: extractTextFromPdfBuffer(new Uint8Array(buffer)) }] };
}

async function enforceRateLimit(
  req: Request,
  res: Response,
  category: RateLimitCategory,
  identifier: string
): Promise<boolean> {
  const decision = await consumeRateLimit({
    category,
    identifier,
    useDistributed: isSupabaseConfigured(),
  });
  applyRateLimitHeaders(res, decision);
  if (!decision.allowed) {
    void logSecurityEvent({
      req,
      eventType: `rate_limit_${category}`,
      outcome: 'rate_limited',
      detail: { category, degraded: Boolean(decision.degraded) },
    });
    if (decision.degraded) {
      res.status(503).json({ error: 'Security rate-limit service temporarily unavailable. Please try again shortly.' });
    } else {
      res.status(429).json({
        error: `Too many requests. Please retry after ${decision.retryAfterSeconds} seconds.`,
      });
    }
    return false;
  }
  return true;
}

function mapSupabaseVersion(v: Record<string, unknown>) {
  const simRaw = Array.isArray(v.similarity_reports) ? v.similarity_reports[0] : v.similarity_reports;
  const sim = simRaw as Record<string, unknown> | null | undefined;
  return {
    id: String(v.id),
    submissionId: String(v.submission_id),
    assignmentId: String(v.assignment_id),
    studentId: String(v.student_id),
    versionNumber: Number(v.version_number),
    idempotencyKey: String(v.idempotency_key),
    originalFilename: String(v.original_filename),
    mimeType: String(v.mime_type),
    fileExt: v.file_ext as AcceptedFileType,
    fileSizeBytes: Number(v.file_size_bytes),
    sha256Checksum: String(v.sha256_checksum),
    submittedAt: String(v.submitted_at),
    isLate: Boolean(v.is_late),
    receiptCode: String(v.receipt_code),
    decisions: ((v.review_decisions ?? []) as Array<Record<string, unknown>>).map((d) => ({
      id: String(d.id),
      submissionId: String(d.submission_id),
      submissionVersionId: String(d.submission_version_id),
      versionNumber: Number(v.version_number),
      reviewerId: String(d.reviewer_id),
      reviewerName: ((d.profiles as { full_name?: string } | null)?.full_name) ?? 'Reviewer',
      decision: d.decision as ReviewDecisionType,
      grade: typeof d.grade === 'string' ? d.grade : null,
      feedback: String(d.feedback),
      publishedAt: String(d.published_at),
    })),
    ...(sim
      ? {
          similarityReport: {
            id: String(sim.id),
            submissionVersionId: String(sim.submission_version_id),
            status: sim.status as SimilarityReport['status'],
            overallScorePercent: Number(sim.overall_score_percent ?? 0),
            peerScorePercent: Number(sim.peer_score_percent ?? 0),
            publicRepoScorePercent: Number(sim.public_repo_score_percent ?? 0),
            filesAnalyzed: Number(sim.files_analyzed ?? 0),
            matchedSources: (sim.matched_sources ?? []) as SimilarityReport['matchedSources'],
            startedAt: sim.started_at ? String(sim.started_at) : null,
            completedAt: sim.completed_at ? String(sim.completed_at) : null,
            errorMessage: sim.error_message ? String(sim.error_message) : null,
          },
        }
      : {}),
  };
}

async function runSupabaseSimilarityAnalysis(params: {
  serviceSb: NonNullable<ReturnType<typeof createServiceRoleSupabaseClient>>;
  assignmentId: string;
  versionId: string;
  studentId: string;
  fileExt: AcceptedFileType;
  filename: string;
  buffer: Buffer;
}): Promise<SimilarityReport | null> {
  const { serviceSb, assignmentId, versionId, studentId, fileExt, filename, buffer } = params;
  const startedAt = new Date().toISOString();
  await serviceSb
    .from('similarity_reports')
    .update({ status: 'running', started_at: startedAt, error_message: null })
    .eq('submission_version_id', versionId);

  try {
    const extracted = extractDocumentsFromBuffer(fileExt, filename, buffer);
    if (extracted.rejectedReason) {
      throw new Error(extracted.rejectedReason);
    }

    const { data: peerRows } = await serviceSb
      .from('submission_versions')
      .select('id, student_id, version_number, original_filename, file_ext, file_size_bytes, storage_path, profiles!student_id(full_name)')
      .eq('assignment_id', assignmentId)
      .neq('student_id', studentId)
      .order('submitted_at', { ascending: false })
      .limit(12);

    const previousSubmissions: ComparisonCorpusEntry[] = [];
    for (const peer of peerRows ?? []) {
      if (Number(peer.file_size_bytes) > 2 * 1024 * 1024) continue;
      const { data: blob } = await serviceSb.storage
        .from('lab-submissions')
        .download(String(peer.storage_path));
      if (!blob) continue;
      const peerBuf = Buffer.from(await blob.arrayBuffer());
      const peerExtracted = extractDocumentsFromBuffer(
        peer.file_ext as AcceptedFileType,
        String(peer.original_filename),
        peerBuf
      );
      if (peerExtracted.rejectedReason) continue;
      const studentName = (peer.profiles as { full_name?: string } | null)?.full_name ?? 'Peer student';
      previousSubmissions.push({
        id: String(peer.id),
        sourceType: 'previous_submission',
        sourceLabel: `${studentName} (v${peer.version_number})`,
        sourceDetail: String(peer.original_filename),
        studentId: String(peer.student_id),
        documents: peerExtracted.documents,
      });
    }

    const analysis = analyzeSubmissionSimilarity({
      documents: extracted.documents,
      studentId,
      previousSubmissions,
    });

    const completedAt = new Date().toISOString();
    const { data: updated } = await serviceSb
      .from('similarity_reports')
      .update({
        status: 'completed',
        overall_score_percent: analysis.overallScorePercent,
        peer_score_percent: analysis.peerScorePercent,
        public_repo_score_percent: analysis.publicRepoScorePercent,
        files_analyzed: analysis.filesAnalyzed,
        matched_sources: analysis.matchedSources,
        completed_at: completedAt,
        error_message: null,
      })
      .eq('submission_version_id', versionId)
      .select('*')
      .maybeSingle();

    if (!updated) return null;
    return {
      id: String(updated.id),
      submissionVersionId: String(updated.submission_version_id),
      status: 'completed',
      overallScorePercent: Number(updated.overall_score_percent ?? 0),
      peerScorePercent: Number(updated.peer_score_percent ?? 0),
      publicRepoScorePercent: Number(updated.public_repo_score_percent ?? 0),
      filesAnalyzed: Number(updated.files_analyzed ?? 0),
      matchedSources: (updated.matched_sources ?? []) as SimilarityReport['matchedSources'],
      startedAt: updated.started_at ? String(updated.started_at) : startedAt,
      completedAt: updated.completed_at ? String(updated.completed_at) : completedAt,
      errorMessage: null,
    };
  } catch (err) {
    await serviceSb
      .from('similarity_reports')
      .update({
        status: 'failed',
        error_message: err instanceof Error ? err.message : 'Similarity job failed',
        completed_at: new Date().toISOString(),
      })
      .eq('submission_version_id', versionId);
    return null;
  }
}

async function resolveUserProfileFromToken(
  sb: NonNullable<ReturnType<typeof createRequestScopedSupabaseClient>>,
  token: string
): Promise<
  | { ok: true; user: UserProfile; courses: Array<{ id: string; code: string; title: string; term: string; timezone: string }>; authUser: NonNullable<Awaited<ReturnType<typeof sb.auth.getUser>>['data']['user']> }
  | { ok: false; error: string; status: 401 | 503 }
> {
  const { data: authData, error: authErr } = await sb.auth.getUser(token);
  if (authErr || !authData.user) {
    return { ok: false, error: authErr?.message || 'Invalid or expired session.', status: 401 };
  }

  const { data: profile, error: profErr } = await sb
    .from('profiles')
    .select('id, email, full_name, avatar_initials, global_role')
    .eq('id', authData.user.id)
    .maybeSingle();

  if (profErr) {
    return { ok: false, error: 'Unable to load user profile.', status: 503 };
  }

  const { data: memberships, error: memErr } = await sb
    .from('course_memberships')
    .select('course_id, role, courses(id, code, title, term, timezone)')
    .eq('user_id', authData.user.id);

  if (memErr) {
    return { ok: false, error: 'Unable to load course memberships.', status: 503 };
  }

  const hasReviewerRole = (memberships ?? []).some((m) => m.role === 'reviewer') || profile?.global_role === 'reviewer';
  const courseIds = (memberships ?? []).map((m) => m.course_id as string);
  const courses = (memberships ?? [])
    .map((m) => {
      const c = m.courses as unknown as { id: string; code: string; title: string; term: string; timezone: string } | null;
      return c;
    })
    .filter((c): c is { id: string; code: string; title: string; term: string; timezone: string } => Boolean(c));

  const user: UserProfile = {
    id: authData.user.id,
    email: profile?.email ?? authData.user.email ?? '',
    fullName: profile?.full_name ?? authData.user.user_metadata?.full_name ?? authData.user.email ?? 'User',
    initials: profile?.avatar_initials ?? 'RD',
    role: hasReviewerRole ? 'reviewer' : 'student',
    courseIds,
  };

  return { ok: true, user, courses, authUser: authData.user };
}

/**
 * Builds the Express application with security headers, CORS/CSRF protection,
 * distributed rate limiting, BFF auth cookies, and all Review Desk API endpoints.
 */
export function createApiApp(existingDemoStore?: DemoStore): { app: Express; demoStore: DemoStore } {
  const demoStore = existingDemoStore ?? new DemoStore();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(correlationIdMiddleware);
  app.use(securityHeadersMiddleware);

  // Request timeout guard (uploads receive 30s; standard API receives 15s)
  app.use('/api', (req, res, next) => {
    const timeoutMs = req.path.endsWith('/submissions') && req.method === 'POST' ? 30_000 : 15_000;
    req.setTimeout(timeoutMs);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'Authorization, Cookie, X-ReviewDesk-Mode, X-Demo-User-Id');
    next();
  });

  app.use('/api', corsAndCsrfMiddleware);
  app.use(express.json({ limit: '512kb' }));

  // 1. Public Config & Landing Preview
  app.get('/api/config', (_req, res) => {
    const demoEnabled = isPublicDemoEnabled() || !isSupabaseConfigured();
    res.json({
      supabaseConfigured: isSupabaseConfigured(),
      demoEnabled,
      wsEnabled: !process.env.VERCEL,
      demoUsers: demoEnabled ? demoStore.users : [],
      demoCourses: demoEnabled ? demoStore.courses : [],
      landingPreview: demoStore.getLandingPreviewData(),
    });
  });

  // 1b. BFF Auth Endpoints (HttpOnly Cookies, Distributed Brute-Force Protection, No Enumeration)
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const cfg = getSupabaseServerConfig();
    if (!cfg) return res.status(503).json({ error: 'Supabase authentication is not configured.' });

    const { email, password } = (req.body || {}) as { email?: unknown; password?: unknown };
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanPassword = typeof password === 'string' ? password : '';

    if (!cleanEmail || !cleanEmail.includes('@') || cleanEmail.length > 254 || !cleanPassword || cleanPassword.length > 512) {
      return res.status(400).json({ error: 'Enter a valid email address and password.' });
    }

    const clientIp = getTrustedClientIp(req);
    const ipOk = await enforceRateLimit(req, res, 'auth_login_ip', `ip:${clientIp}`);
    if (!ipOk) return;

    // Pre-check failed-login bucket without incrementing before verification
    const failedCooldown = await peekRateLimit({
      category: 'auth_login_failed',
      identifier: `acct:${cleanEmail}`,
      useDistributed: isSupabaseConfigured(),
    });
    if (!failedCooldown.allowed) {
      applyRateLimitHeaders(res, failedCooldown);
      void logSecurityEvent({
        req,
        eventType: 'rate_limit_auth_login_failed',
        outcome: 'rate_limited',
        detail: { emailHash: hashIdentifier(cleanEmail), degraded: Boolean(failedCooldown.degraded) },
      });
      if (failedCooldown.degraded) {
        return res.status(503).json({ error: 'Security rate-limit service temporarily unavailable. Please try again shortly.' });
      }
      return res.status(429).json({
        error: `Too many failed sign-in attempts. Please retry after ${failedCooldown.retryAfterSeconds} seconds.`,
      });
    }

    const sbAuth = createRequestScopedSupabaseClient(cfg.anonKey);
    if (!sbAuth) return res.status(503).json({ error: 'Authentication service unavailable.' });

    const { data, error } = await sbAuth.auth.signInWithPassword({
      email: cleanEmail,
      password: cleanPassword,
    });

    if (error || !data.session || !data.user) {
      const failAllowed = await enforceRateLimit(req, res, 'auth_login_failed', `acct:${cleanEmail}`);
      void logSecurityEvent({
        req,
        eventType: 'auth_login_failed',
        outcome: failAllowed ? 'denied' : 'rate_limited',
        detail: { emailHash: hashIdentifier(cleanEmail) },
      });
      if (!failAllowed) return;
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    // Check if account is already throttled from prior brute-force attempts
    const scoped = createRequestScopedSupabaseClient(data.session.access_token);
    if (!scoped) return res.status(503).json({ error: 'Authentication service unavailable.' });

    const resolved = await resolveUserProfileFromToken(scoped, data.session.access_token);
    if (!resolved.ok) {
      return res.status(resolved.status).json({ error: resolved.error });
    }

    await clearRateLimit('auth_login_failed', `acct:${cleanEmail}`);
    setAuthCookies(req, res, data.session.access_token, data.session.refresh_token, data.session.expires_in ?? 3600);

    void logSecurityEvent({
      req,
      eventType: 'auth_login_success',
      outcome: 'allowed',
      actorId: resolved.user.id,
      actorRole: resolved.user.role,
    });

    return res.json({
      user: resolved.user,
      courses: resolved.courses,
      mode: 'supabase',
      realtimeToken: data.session.access_token,
    });
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    const token = getBearerToken(req);
    if (token && isSupabaseConfigured()) {
      const serviceSb = createServiceRoleSupabaseClient();
      const scoped = createRequestScopedSupabaseClient(token);
      if (serviceSb) {
        try {
          await serviceSb.auth.admin.signOut(token, 'global');
        } catch {
          // non-fatal
        }
      } else if (scoped) {
        try {
          await scoped.auth.signOut();
        } catch {
          // non-fatal
        }
      }
      void logSecurityEvent({
        req,
        eventType: 'auth_logout',
        outcome: 'allowed',
      });
    }
    clearAuthCookies(req, res);
    return res.json({ ok: true });
  });

  app.post('/api/auth/refresh', async (req: Request, res: Response) => {
    const cfg = getSupabaseServerConfig();
    if (!cfg) return res.status(503).json({ error: 'Supabase not configured.' });
    const cookies = parseCookies(req);
    const refreshToken = cookies[REFRESH_COOKIE_NAME];
    if (!refreshToken) return res.status(401).json({ error: 'No refresh session available.' });

    const sb = createRequestScopedSupabaseClient(cfg.anonKey);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data, error } = await sb.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session) {
      clearAuthCookies(req, res);
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    setAuthCookies(req, res, data.session.access_token, data.session.refresh_token, data.session.expires_in ?? 3600);
    return res.json({ realtimeToken: data.session.access_token });
  });

  app.post('/api/auth/reset-password', async (req: Request, res: Response) => {
    const cfg = getSupabaseServerConfig();
    if (!cfg) return res.status(503).json({ error: 'Supabase not configured.' });

    const { email, redirectTo } = (req.body || {}) as { email?: unknown; redirectTo?: unknown };
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanEmail || !cleanEmail.includes('@') || cleanEmail.length > 254) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }

    const clientIp = getTrustedClientIp(req);
    if (!(await enforceRateLimit(req, res, 'auth_reset_ip', `ip:${clientIp}`))) return;
    if (!(await enforceRateLimit(req, res, 'auth_reset', `acct:${cleanEmail}`))) return;

    const allowedOrigins = getAllowedOrigins(req);
    const validatedRedirect = validateCallbackRedirectUrl(redirectTo, allowedOrigins);
    if (redirectTo !== undefined && !validatedRedirect) {
      return res.status(400).json({ error: 'Invalid callback redirect URL.' });
    }

    const origin = Array.from(allowedOrigins)[0] || '';
    const finalRedirect = validatedRedirect
      ? (validatedRedirect.startsWith('/') && origin ? `${origin}${validatedRedirect}` : validatedRedirect)
      : origin
        ? `${origin}/auth/callback`
        : undefined;

    const sb = createRequestScopedSupabaseClient(cfg.anonKey);
    if (sb) {
      try {
        await sb.auth.resetPasswordForEmail(cleanEmail, finalRedirect ? { redirectTo: finalRedirect } : undefined);
      } catch {
        // Generic response below prevents account enumeration
      }
    }

    void logSecurityEvent({
      req,
      eventType: 'auth_password_reset_requested',
      outcome: 'allowed',
      detail: { emailHash: hashIdentifier(cleanEmail) },
    });

    return res.json({
      message: 'If an account matches that email address, password reset instructions have been sent.',
    });
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    const clientIp = getTrustedClientIp(req);
    if (!(await enforceRateLimit(req, res, 'auth_register', `ip:${clientIp}`))) return;
    void logSecurityEvent({
      req,
      eventType: 'auth_register_blocked',
      outcome: 'denied',
    });
    return res.status(403).json({
      error: 'Self-registration is disabled. Accounts and course roles are provisioned by course administrators.',
    });
  });

  // 2. Authenticated Session / Profile (supports HttpOnly cookies + transparent refresh + Bearer token)
  app.get('/api/me', async (req: Request, res: Response) => {
    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Select a demo persona to enter the sandbox.' });
      return res.json({ user: actor, courses: demoStore.courses, mode: 'demo' });
    }

    const cfg = getSupabaseServerConfig();
    if (!cfg) return res.status(503).json({ error: 'Supabase is not configured.' });

    let token = getBearerToken(req);
    const cookies = parseCookies(req);
    const refreshToken = cookies[REFRESH_COOKIE_NAME];

    if (!token && refreshToken && !req.headers.authorization) {
      const sbRefresh = createRequestScopedSupabaseClient(cfg.anonKey);
      if (sbRefresh) {
        const { data } = await sbRefresh.auth.refreshSession({ refresh_token: refreshToken });
        if (data.session) {
          token = data.session.access_token;
          setAuthCookies(req, res, data.session.access_token, data.session.refresh_token, data.session.expires_in ?? 3600);
        }
      }
    }

    if (!token) return res.status(401).json({ error: 'Authentication required.' });

    let sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase is not configured.' });

    let resolved = await resolveUserProfileFromToken(sb, token);
    if (!resolved.ok && resolved.status === 401 && refreshToken && !req.headers.authorization) {
      const sbRefresh = createRequestScopedSupabaseClient(cfg.anonKey);
      if (sbRefresh) {
        const { data } = await sbRefresh.auth.refreshSession({ refresh_token: refreshToken });
        if (data.session) {
          token = data.session.access_token;
          setAuthCookies(req, res, data.session.access_token, data.session.refresh_token, data.session.expires_in ?? 3600);
          sb = createRequestScopedSupabaseClient(token);
          if (sb) {
            resolved = await resolveUserProfileFromToken(sb, token);
          }
        }
      }
    }

    if (!resolved.ok) {
      return res.status(resolved.status).json({ error: resolved.error });
    }

    if (!(await enforceRateLimit(req, res, 'auth_read', `user:${resolved.user.id}`))) return;

    return res.json({
      user: resolved.user,
      courses: resolved.courses,
      mode: 'supabase',
      realtimeToken: req.headers.authorization ? undefined : token,
    });
  });

  // 3. Student Assignments List
  app.get('/api/student/assignments', async (req: Request, res: Response) => {
    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'auth_read', `demo:${actor.id}`))) return;
      return res.json({ items: demoStore.getStudentAssignments(actor) });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_read', `user:${authData.user.id}`))) return;

    const { data: assignments, error } = await sb
      .from('assignments')
      .select('*, courses(code, title)')
      .order('deadline_at', { ascending: true });
    if (error) return res.status(400).json({ error: sanitizeClientError(error, 'Could not load assignments.') });

    const { data: submissions, error: subErr } = await sb
      .from('submissions')
      .select('*, submission_versions(*, review_decisions(*, profiles!reviewer_id(full_name)))')
      .eq('student_id', authData.user.id);
    if (subErr) return res.status(400).json({ error: sanitizeClientError(subErr, 'Could not load submissions.') });

    const items = (assignments ?? []).map((a) => {
      const courseRel = a.courses as unknown as { code: string; title: string } | null;
      const subRow = (submissions ?? []).find((s) => s.assignment_id === a.id);
      const versions = ((subRow?.submission_versions ?? []) as Array<Record<string, unknown>>)
        .sort((x, y) => Number(x.version_number) - Number(y.version_number))
        .map((v) => mapSupabaseVersion(v));

      const latestVersion = versions.length > 0 ? versions[versions.length - 1] : null;
      const allDecisions = versions.flatMap((v) => v.decisions);
      const latestFeedback = allDecisions.length > 0 ? allDecisions[allDecisions.length - 1] : null;

      return {
        assignment: {
          id: String(a.id),
          courseId: String(a.course_id),
          courseCode: courseRel?.code ?? 'CS',
          courseTitle: courseRel?.title ?? 'Course',
          title: String(a.title),
          instructions: String(a.instructions),
          acceptedTypes: a.accepted_types as AcceptedFileType[],
          maxFileSizeBytes: Number(a.max_file_size_bytes),
          deadlineAt: String(a.deadline_at),
          timezone: String(a.timezone || 'Asia/Kolkata'),
          latePolicy: a.late_policy as LatePolicy,
          createdAt: String(a.created_at),
          updatedAt: String(a.updated_at),
        },
        submission: subRow
          ? {
              id: String(subRow.id),
              assignmentId: String(subRow.assignment_id),
              courseId: String(a.course_id),
              courseCode: courseRel?.code ?? 'CS',
              assignmentTitle: String(a.title),
              studentId: String(subRow.student_id),
              studentName: authData.user.user_metadata?.full_name ?? authData.user.email ?? 'Student',
              studentEmail: authData.user.email ?? '',
              latestVersionNumber: Number(subRow.latest_version_number),
              status: subRow.status,
              updatedAt: String(subRow.updated_at),
              versions,
            }
          : null,
        status: subRow ? subRow.status : 'not_submitted',
        latestVersion,
        latestFeedback,
      };
    });

    return res.json({ items });
  });

  // 4. Reviewer Assignments List, Create, and Edit
  app.get('/api/reviewer/assignments', async (req: Request, res: Response) => {
    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor || actor.role !== 'reviewer') return res.status(403).json({ error: 'Reviewer access required.' });
      if (!(await enforceRateLimit(req, res, 'auth_read', `demo:${actor.id}`))) return;
      return res.json({ assignments: demoStore.getReviewerAssignments(actor) });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_read', `user:${authData.user.id}`))) return;

    const { data: memberships } = await sb
      .from('course_memberships')
      .select('course_id')
      .eq('user_id', authData.user.id)
      .eq('role', 'reviewer');
    if (!memberships || memberships.length === 0) {
      return res.status(403).json({ error: 'Reviewer access required.' });
    }

    const { data, error } = await sb
      .from('assignments')
      .select('*, courses(code, title)')
      .order('created_at', { ascending: false });
    if (error) return res.status(400).json({ error: sanitizeClientError(error, 'Could not load assignments.') });

    const assignments = (data ?? []).map((a) => {
      const c = a.courses as unknown as { code: string; title: string } | null;
      return {
        id: String(a.id),
        courseId: String(a.course_id),
        courseCode: c?.code ?? 'CS',
        courseTitle: c?.title ?? 'Course',
        title: String(a.title),
        instructions: String(a.instructions),
        acceptedTypes: a.accepted_types as AcceptedFileType[],
        maxFileSizeBytes: Number(a.max_file_size_bytes),
        deadlineAt: String(a.deadline_at),
        timezone: String(a.timezone || 'Asia/Kolkata'),
        latePolicy: a.late_policy as LatePolicy,
        createdAt: String(a.created_at),
        updatedAt: String(a.updated_at),
      };
    });

    return res.json({ assignments });
  });

  app.post('/api/reviewer/assignments', async (req: Request, res: Response) => {
    const body = req.body as {
      courseId: string;
      title: string;
      instructions: string;
      acceptedTypes: AcceptedFileType[];
      maxFileSizeBytes: number;
      deadlineAt: string;
      timezone?: string;
      latePolicy: LatePolicy;
    };

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'admin_mutation', `demo:${actor.id}`))) return;
      const result = demoStore.createAssignment(actor, body);
      if (result.error) return res.status(result.statusCode || 400).json({ error: result.error });
      return res.status(201).json({ assignment: result.assignment });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'admin_mutation', `user:${authData.user.id}`))) return;

    if (!isValidUuid(body.courseId)) {
      return res.status(400).json({ error: 'Invalid courseId.' });
    }

    const { data: membership } = await sb
      .from('course_memberships')
      .select('role')
      .eq('course_id', body.courseId)
      .eq('user_id', authData.user.id)
      .eq('role', 'reviewer')
      .maybeSingle();

    if (!membership) {
      void logSecurityEvent({
        req,
        eventType: 'assignment_create_denied',
        outcome: 'denied',
        actorId: authData.user.id,
        targetId: body.courseId,
      });
      return res.status(403).json({ error: 'Only assigned course reviewers can create assignments.' });
    }

    const check = validateAssignmentPayload(body);
    if (!check.valid) return res.status(400).json({ error: check.error });

    const { data, error } = await sb
      .from('assignments')
      .insert({
        course_id: body.courseId,
        title: body.title.trim(),
        instructions: body.instructions.trim(),
        accepted_types: body.acceptedTypes,
        max_file_size_bytes: body.maxFileSizeBytes,
        deadline_at: new Date(body.deadlineAt).toISOString(),
        timezone: body.timezone || 'Asia/Kolkata',
        late_policy: body.latePolicy,
        created_by: authData.user.id,
      })
      .select('*, courses(code, title)')
      .single();

    if (error) return res.status(403).json({ error: sanitizeClientError(error, 'Assignment creation rejected.') });

    void logSecurityEvent({
      req,
      eventType: 'assignment_created',
      outcome: 'allowed',
      actorId: authData.user.id,
      actorRole: 'reviewer',
      targetId: String(data.id),
    });

    const c = data.courses as unknown as { code: string; title: string } | null;
    return res.status(201).json({
      assignment: {
        id: data.id,
        courseId: data.course_id,
        courseCode: c?.code ?? 'CS',
        courseTitle: c?.title ?? 'Course',
        title: data.title,
        instructions: data.instructions,
        acceptedTypes: data.accepted_types,
        maxFileSizeBytes: data.max_file_size_bytes,
        deadlineAt: data.deadline_at,
        timezone: data.timezone,
        latePolicy: data.late_policy,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
      },
    });
  });

  app.put('/api/reviewer/assignments/:assignmentId', async (req: Request, res: Response) => {
    const assignmentId = String(req.params.assignmentId);
    const body = req.body as {
      title: string;
      instructions: string;
      acceptedTypes: AcceptedFileType[];
      maxFileSizeBytes: number;
      deadlineAt: string;
      timezone?: string;
      latePolicy: LatePolicy;
    };

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'admin_mutation', `demo:${actor.id}`))) return;
      const result = demoStore.updateAssignment(actor, assignmentId, body);
      if (result.error) return res.status(result.statusCode || 400).json({ error: result.error });
      return res.json({ assignment: result.assignment });
    }

    if (!isValidUuid(assignmentId)) {
      return res.status(400).json({ error: 'Invalid assignment identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'admin_mutation', `user:${authData.user.id}`))) return;

    const check = validateAssignmentPayload(body);
    if (!check.valid) return res.status(400).json({ error: check.error });

    const { data, error } = await sb
      .from('assignments')
      .update({
        title: body.title.trim(),
        instructions: body.instructions.trim(),
        accepted_types: body.acceptedTypes,
        max_file_size_bytes: body.maxFileSizeBytes,
        deadline_at: new Date(body.deadlineAt).toISOString(),
        timezone: body.timezone || 'Asia/Kolkata',
        late_policy: body.latePolicy,
        updated_at: new Date().toISOString(),
      })
      .eq('id', assignmentId)
      .select('*, courses(code, title)')
      .single();

    if (error) return res.status(403).json({ error: sanitizeClientError(error, 'Assignment update rejected.') });

    void logSecurityEvent({
      req,
      eventType: 'assignment_updated',
      outcome: 'allowed',
      actorId: authData.user.id,
      actorRole: 'reviewer',
      targetId: assignmentId,
    });

    const c = data.courses as unknown as { code: string; title: string } | null;
    return res.json({
      assignment: {
        id: data.id,
        courseId: data.course_id,
        courseCode: c?.code ?? 'CS',
        courseTitle: c?.title ?? 'Course',
        title: data.title,
        instructions: data.instructions,
        acceptedTypes: data.accepted_types,
        maxFileSizeBytes: data.max_file_size_bytes,
        deadlineAt: data.deadline_at,
        timezone: data.timezone,
        latePolicy: data.late_policy,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
      },
    });
  });

  // 5. Reviewer Queue (with Automated Similarity Scores)
  app.get('/api/reviewer/queue', async (req: Request, res: Response) => {
    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor || actor.role !== 'reviewer') return res.status(403).json({ error: 'Reviewer access required.' });
      if (!(await enforceRateLimit(req, res, 'auth_read', `demo:${actor.id}`))) return;
      return res.json({ items: demoStore.getReviewQueue(actor) });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_read', `user:${authData.user.id}`))) return;

    const { data: memberships } = await sb
      .from('course_memberships')
      .select('course_id, role')
      .eq('user_id', authData.user.id)
      .eq('role', 'reviewer');
    if (!memberships || memberships.length === 0) {
      void logSecurityEvent({
        req,
        eventType: 'reviewer_queue_denied',
        outcome: 'denied',
        actorId: authData.user.id,
      });
      return res.status(403).json({ error: 'Reviewer access required.' });
    }

    const { data, error } = await sb
      .from('submissions')
      .select(`
        id, assignment_id, student_id, latest_version_number, status, updated_at,
        profiles!student_id(full_name, email),
        assignments(id, course_id, title, deadline_at, timezone, courses(code)),
        submission_versions(id, version_number, original_filename, file_ext, file_size_bytes, submitted_at, is_late, similarity_reports(*), review_decisions(grade, published_at))
      `)
      .gt('latest_version_number', 0)
      .order('updated_at', { ascending: false });

    if (error) return res.status(403).json({ error: sanitizeClientError(error, 'Access denied.') });

    const items = (data ?? [])
      .map((row) => {
        const versions = ((row.submission_versions ?? []) as Array<Record<string, unknown>>).sort(
          (a, b) => Number(a.version_number) - Number(b.version_number)
        );
        const latest = versions[versions.length - 1];
        if (!latest) return null;
        const asgn = row.assignments as unknown as {
          id: string;
          course_id: string;
          title: string;
          deadline_at: string;
          timezone: string;
          courses: { code: string } | null;
        };
        const student = row.profiles as unknown as { full_name: string; email: string } | null;
        const simRaw = Array.isArray(latest.similarity_reports)
          ? latest.similarity_reports[0]
          : latest.similarity_reports;
        const sim = simRaw as Record<string, unknown> | null;
        const latestDecisions = ((latest.review_decisions ?? []) as Array<Record<string, unknown>>).sort(
          (a, b) => String(a.published_at ?? '').localeCompare(String(b.published_at ?? ''))
        );
        const latestDecision = latestDecisions[latestDecisions.length - 1];
        const latestGrade =
          typeof latestDecision?.grade === 'string' && latestDecision.grade.trim()
            ? latestDecision.grade.trim()
            : null;

        return {
          submissionId: row.id,
          assignmentId: row.assignment_id,
          courseId: asgn?.course_id ?? '',
          courseCode: asgn?.courses?.code ?? 'CS',
          assignmentTitle: asgn?.title ?? 'Assignment',
          studentId: row.student_id,
          studentName: student?.full_name ?? 'Student',
          studentEmail: student?.email ?? '',
          latestVersionId: String(latest.id),
          latestVersionNumber: Number(latest.version_number),
          originalFilename: String(latest.original_filename),
          fileExt: latest.file_ext as AcceptedFileType,
          fileSizeBytes: Number(latest.file_size_bytes),
          submittedAt: String(latest.submitted_at),
          deadlineAt: asgn?.deadline_at ?? '',
          timezone: asgn?.timezone ?? 'Asia/Kolkata',
          isLate: Boolean(latest.is_late),
          status: row.status,
          latestGrade,
          similarityReport: sim
            ? {
                id: String(sim.id),
                submissionVersionId: String(sim.submission_version_id),
                status: sim.status,
                overallScorePercent: Number(sim.overall_score_percent ?? 0),
                peerScorePercent: Number(sim.peer_score_percent ?? 0),
                publicRepoScorePercent: Number(sim.public_repo_score_percent ?? 0),
                filesAnalyzed: Number(sim.files_analyzed ?? 0),
                matchedSources: (sim.matched_sources ?? []) as unknown[],
                startedAt: sim.started_at ? String(sim.started_at) : null,
                completedAt: sim.completed_at ? String(sim.completed_at) : null,
                errorMessage: sim.error_message ? String(sim.error_message) : null,
              }
            : null,
        };
      })
      .filter(Boolean);

    return res.json({ items });
  });

  // 5b. Export Instructor Review Feedback & Grades CSV Report (Reviewer-only, Formula-Safe RFC 4180)
  app.get('/api/reviewer/export-csv', async (req: Request, res: Response) => {
    const assignmentId = typeof req.query.assignmentId === 'string' ? req.query.assignmentId.trim() : 'all';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : '';
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `review-desk-grades-feedback-${dateStamp}.csv`;

    const validStatuses = new Set(['all', 'submitted', 'revision_requested', 'reviewed']);
    if (!validStatuses.has(status)) {
      return res.status(400).json({ error: 'Invalid status filter.' });
    }

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      const category: RateLimitCategory = search.trim() ? 'search_query' : 'auth_read';
      if (!(await enforceRateLimit(req, res, category, `demo:${actor.id}`))) return;
      const result = demoStore.exportInstructorCsv(actor, { assignmentId, status, search });
      if (result.error || result.csv === undefined) {
        return res.status(result.statusCode || 403).json({ error: result.error ?? 'Export denied.' });
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Export-Row-Count', String(result.rowCount ?? 0));
      return res.send(result.csv);
    }

    if (assignmentId !== 'all' && !isValidUuid(assignmentId)) {
      return res.status(400).json({ error: 'Invalid assignmentId filter.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });

    const category: RateLimitCategory = search.trim() ? 'search_query' : 'auth_read';
    if (!(await enforceRateLimit(req, res, category, `user:${authData.user.id}`))) return;

    const { data: memberships, error: memErr } = await sb
      .from('course_memberships')
      .select('course_id, role')
      .eq('user_id', authData.user.id)
      .eq('role', 'reviewer');

    if (memErr || !memberships || memberships.length === 0) {
      return res.status(403).json({ error: 'Only assigned course instructors can export review reports.' });
    }

    let queryBuilder = sb
      .from('submissions')
      .select(`
        id, assignment_id, student_id, latest_version_number, status, updated_at,
        profiles!student_id(full_name, email),
        assignments(id, course_id, title, timezone, courses(code)),
        submission_versions(
          id, submission_id, assignment_id, student_id, version_number, idempotency_key,
          original_filename, mime_type, file_ext, file_size_bytes, sha256_checksum,
          submitted_at, is_late, receipt_code,
          review_decisions(id, submission_id, submission_version_id, reviewer_id, decision, grade, feedback, published_at, profiles!reviewer_id(full_name)),
          similarity_reports(id, submission_version_id, status, overall_score_percent, peer_score_percent, public_repo_score_percent, files_analyzed, matched_sources, started_at, completed_at)
        )
      `)
      .gt('latest_version_number', 0);

    if (assignmentId && assignmentId !== 'all') {
      queryBuilder = queryBuilder.eq('assignment_id', assignmentId);
    }
    if (status && status !== 'all') {
      queryBuilder = queryBuilder.eq('status', status);
    }

    const { data, error } = await queryBuilder;
    if (error) return res.status(403).json({ error: sanitizeClientError(error, 'Export denied.') });

    const tzMap: Record<string, string> = {};
    const q = search.trim().toLowerCase();
    const mapped: SubmissionRecord[] = [];

    for (const row of data ?? []) {
      const asgn = row.assignments as unknown as {
        id: string;
        course_id: string;
        title: string;
        timezone: string;
        courses: { code: string } | null;
      };
      if (!asgn) continue;
      tzMap[asgn.id] = asgn.timezone || 'Asia/Kolkata';
      const student = row.profiles as unknown as { full_name: string; email: string } | null;
      const versions = ((row.submission_versions ?? []) as Array<Record<string, unknown>>)
        .sort((a, b) => Number(a.version_number) - Number(b.version_number))
        .map((v) => mapSupabaseVersion(v) as SubmissionRecord['versions'][number]);

      const subRec: SubmissionRecord = {
        id: String(row.id),
        assignmentId: String(row.assignment_id),
        courseId: asgn.course_id,
        courseCode: asgn.courses?.code ?? 'CS',
        assignmentTitle: asgn.title,
        studentId: String(row.student_id),
        studentName: student?.full_name ?? 'Student',
        studentEmail: student?.email ?? '',
        latestVersionNumber: Number(row.latest_version_number),
        status: row.status as SubmissionRecord['status'],
        updatedAt: String(row.updated_at),
        versions,
      };

      if (q) {
        const latest = versions[versions.length - 1];
        const hit =
          subRec.studentName.toLowerCase().includes(q) ||
          subRec.studentEmail.toLowerCase().includes(q) ||
          subRec.assignmentTitle.toLowerCase().includes(q) ||
          (latest?.originalFilename.toLowerCase().includes(q) ?? false);
        if (!hit) continue;
      }

      mapped.push(subRec);
    }

    const csvRows = buildInstructorCsvRows(mapped, tzMap);
    const csv = buildInstructorCsvReport(csvRows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Export-Row-Count', String(csvRows.length));
    return res.send(csv);
  });

  // 6. Submission Detail (Authorization-gated for Student own OR Assigned Course Reviewer)
  app.get('/api/submissions/:submissionId', async (req: Request, res: Response) => {
    const submissionId = String(req.params.submissionId);
    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'auth_read', `demo:${actor.id}`))) return;
      const detail = demoStore.getSubmissionDetail(actor, submissionId);
      if (!detail) return res.status(403).json({ error: 'You do not have permission to view this submission.' });
      return res.json(detail);
    }

    if (!isValidUuid(submissionId)) {
      return res.status(400).json({ error: 'Invalid submission identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_read', `user:${authData.user.id}`))) return;

    const { data: sub, error } = await sb
      .from('submissions')
      .select(`
        *,
        profiles!student_id(full_name, email),
        assignments(*, courses(code, title)),
        submission_versions(*, review_decisions(*, profiles!reviewer_id(full_name)), similarity_reports(*))
      `)
      .eq('id', submissionId)
      .maybeSingle();

    if (error || !sub) {
      void logSecurityEvent({
        req,
        eventType: 'submission_access_denied',
        outcome: 'denied',
        actorId: authData.user.id,
        targetId: submissionId,
      });
      return res.status(403).json({ error: 'Submission not found or access denied.' });
    }

    const versionIds = ((sub.submission_versions ?? []) as Array<{ id: string }>).map((v) => v.id);
    const { data: draftRows } = versionIds.length
      ? await sb.from('review_drafts').select('*').in('submission_version_id', versionIds)
      : { data: [] };

    const drafts: Record<string, { submissionVersionId: string; reviewerId: string; draftText: string; updatedByName: string; updatedAt: string }> = {};
    for (const d of draftRows ?? []) {
      drafts[String(d.submission_version_id)] = {
        submissionVersionId: String(d.submission_version_id),
        reviewerId: String(d.reviewer_id),
        draftText: String(d.draft_text),
        updatedByName: String(d.last_editor_name || 'Reviewer'),
        updatedAt: String(d.updated_at),
      };
    }

    const asgn = sub.assignments as Record<string, unknown>;
    const courseRel = asgn.courses as { code: string; title: string } | null;
    const studentRel = sub.profiles as { full_name: string; email: string } | null;

    const versions = ((sub.submission_versions ?? []) as Array<Record<string, unknown>>)
      .sort((a, b) => Number(a.version_number) - Number(b.version_number))
      .map((v) => mapSupabaseVersion(v));

    return res.json({
      assignment: {
        id: String(asgn.id),
        courseId: String(asgn.course_id),
        courseCode: courseRel?.code ?? 'CS',
        courseTitle: courseRel?.title ?? 'Course',
        title: String(asgn.title),
        instructions: String(asgn.instructions),
        acceptedTypes: asgn.accepted_types as AcceptedFileType[],
        maxFileSizeBytes: Number(asgn.max_file_size_bytes),
        deadlineAt: String(asgn.deadline_at),
        timezone: String(asgn.timezone || 'Asia/Kolkata'),
        latePolicy: asgn.late_policy as LatePolicy,
        createdAt: String(asgn.created_at),
        updatedAt: String(asgn.updated_at),
      },
      submission: {
        id: String(sub.id),
        assignmentId: String(sub.assignment_id),
        courseId: String(asgn.course_id),
        courseCode: courseRel?.code ?? 'CS',
        assignmentTitle: String(asgn.title),
        studentId: String(sub.student_id),
        studentName: studentRel?.full_name ?? 'Student',
        studentEmail: studentRel?.email ?? '',
        latestVersionNumber: Number(sub.latest_version_number),
        status: sub.status,
        updatedAt: String(sub.updated_at),
        versions,
      },
      drafts,
    });
  });

  // 7. Student File Upload & Idempotent Version Finalization
  const rawUploadParser = express.raw({
    type: [
      'application/pdf',
      'application/zip',
      'application/x-zip-compressed',
      'application/octet-stream',
    ],
    limit: '35mb',
  });

  app.post('/api/assignments/:assignmentId/submissions', rawUploadParser, async (req: Request, res: Response) => {
    const assignmentId = String(req.params.assignmentId);
    const rawFilename = safeDecodeHeaderFilename(req.headers['x-file-name']);
    const mimeType = String(req.headers['x-file-mime'] || req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
    const idempotencyKey = String(req.headers['x-idempotency-key'] || crypto.randomUUID()).trim().slice(0, 128);
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    if (buffer.length === 0) {
      return res.status(400).json({ error: 'Upload payload is empty. Select a valid PDF or ZIP file.' });
    }

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'file_upload', `demo:${actor.id}`))) return;
      if (rawFilename.toLowerCase().endsWith('.zip')) {
        const zipCheck = inspectAndExtractZip(new Uint8Array(buffer));
        if (zipCheck.rejectedReason) {
          return res.status(400).json({ error: zipCheck.rejectedReason });
        }
      }
      const result = demoStore.submitVersion({
        actor,
        assignmentId,
        originalFilename: rawFilename,
        mimeType,
        idempotencyKey,
        buffer,
      });
      if (result.error) return res.status(result.statusCode || 400).json({ error: result.error });
      return res.status(201).json({
        version: result.version,
        submission: result.submission,
      });
    }

    if (!isValidUuid(assignmentId)) {
      return res.status(400).json({ error: 'Invalid assignment identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });

    if (!(await enforceRateLimit(req, res, 'submission_create', `user:${authData.user.id}`))) return;
    if (!(await enforceRateLimit(req, res, 'file_upload', `user:${authData.user.id}`))) return;

    const { data: assignment, error: asgnErr } = await sb
      .from('assignments')
      .select('*')
      .eq('id', assignmentId)
      .single();
    if (asgnErr || !assignment) return res.status(404).json({ error: 'Assignment not found or access denied.' });

    const { data: membership } = await sb
      .from('course_memberships')
      .select('role')
      .eq('course_id', assignment.course_id)
      .eq('user_id', authData.user.id)
      .maybeSingle();

    if (!membership || membership.role !== 'student') {
      void logSecurityEvent({
        req,
        eventType: 'submission_upload_denied',
        outcome: 'denied',
        actorId: authData.user.id,
        targetId: assignmentId,
      });
      return res.status(403).json({ error: 'Only enrolled students in this course can submit coursework.' });
    }

    const deadlineCheck = evaluateDeadline(new Date().toISOString(), assignment.deadline_at, assignment.late_policy);
    if (!deadlineCheck.allowed) return res.status(422).json({ error: deadlineCheck.reason });

    const fileCheck = validateSubmissionFile({
      filename: rawFilename,
      mimeType,
      sizeBytes: buffer.length,
      headerBytes: new Uint8Array(buffer.subarray(0, 8)),
      acceptedTypes: assignment.accepted_types as AcceptedFileType[],
      maxFileSizeBytes: Number(assignment.max_file_size_bytes),
    });
    if (!fileCheck.valid || !fileCheck.ext) {
      return res.status(400).json({ error: fileCheck.error });
    }

    if (fileCheck.ext === 'zip') {
      const zipCheck = inspectAndExtractZip(new Uint8Array(buffer));
      if (zipCheck.rejectedReason) {
        return res.status(400).json({ error: zipCheck.rejectedReason });
      }
    }

    // Idempotency pre-check before uploading a duplicate object to Storage
    const { data: existingVersion } = await sb
      .from('submission_versions')
      .select('*')
      .eq('assignment_id', assignment.id)
      .eq('student_id', authData.user.id)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingVersion) {
      return res.status(200).json({
        version: mapSupabaseVersion(existingVersion as Record<string, unknown>),
      });
    }

    // Per-student cumulative storage quota check
    const { data: usageRows } = await sb
      .from('submission_versions')
      .select('file_size_bytes')
      .eq('student_id', authData.user.id);
    const usedBytes = (usageRows ?? []).reduce((sum, r) => sum + Number(r.file_size_bytes ?? 0), 0);
    if (usedBytes + buffer.length > MAX_STUDENT_STORAGE_BYTES) {
      return res.status(413).json({ error: 'Per-user submission storage quota exceeded.' });
    }

    const safeName = sanitizeFilename(rawFilename);
    const storagePath = `${assignment.course_id}/${assignment.id}/${authData.user.id}/${crypto.randomUUID()}/${safeName}`;
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    const { error: uploadErr } = await sb.storage
      .from('lab-submissions')
      .upload(storagePath, buffer, {
        contentType: fileCheck.ext === 'pdf' ? 'application/pdf' : 'application/zip',
        upsert: false,
      });

    if (uploadErr) {
      return res.status(403).json({ error: sanitizeClientError(uploadErr, 'Storage upload rejected.') });
    }

    const { data: finalized, error: rpcErr } = await sb.rpc('finalize_submission_version', {
      p_assignment_id: assignment.id,
      p_student_id: authData.user.id,
      p_idempotency_key: idempotencyKey,
      p_original_filename: safeName,
      p_mime_type: fileCheck.ext === 'pdf' ? 'application/pdf' : 'application/zip',
      p_file_ext: fileCheck.ext,
      p_file_size_bytes: buffer.length,
      p_storage_path: storagePath,
      p_sha256_checksum: sha256,
    });

    const serviceSb = createServiceRoleSupabaseClient();

    if (rpcErr || !finalized) {
      if (serviceSb) {
        await serviceSb.storage.from('lab-submissions').remove([storagePath]);
      } else {
        await sb.storage.from('lab-submissions').remove([storagePath]);
      }
      return res.status(400).json({ error: sanitizeClientError(rpcErr, 'Could not finalize submission.') });
    }

    if (finalized.storage_path !== storagePath && serviceSb) {
      await serviceSb.storage.from('lab-submissions').remove([storagePath]);
    } else if (serviceSb) {
      await runSupabaseSimilarityAnalysis({
        serviceSb,
        assignmentId: String(assignment.id),
        versionId: String(finalized.id),
        studentId: authData.user.id,
        fileExt: fileCheck.ext,
        filename: safeName,
        buffer,
      });
    }

    void logSecurityEvent({
      req,
      eventType: 'submission_version_created',
      outcome: 'allowed',
      actorId: authData.user.id,
      actorRole: 'student',
      targetId: String(finalized.id),
      detail: { versionNumber: Number(finalized.version_number), fileSizeBytes: buffer.length },
    });

    return res.status(201).json({
      version: mapSupabaseVersion(finalized as Record<string, unknown>),
    });
  });

  // 8. Private Reviewer Draft Save
  app.put('/api/versions/:versionId/draft', async (req: Request, res: Response) => {
    const versionId = String(req.params.versionId);
    const rawDraft = (req.body as { draftText?: unknown })?.draftText;
    const draftText = typeof rawDraft === 'string' ? rawDraft.slice(0, 20_000) : '';

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'auth_write', `demo:${actor.id}`))) return;
      const result = demoStore.saveDraft(actor, versionId, draftText);
      if (result.error) return res.status(result.statusCode || 400).json({ error: result.error });
      return res.json({ draft: result.draft });
    }

    if (!isValidUuid(versionId)) {
      return res.status(400).json({ error: 'Invalid version identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_write', `user:${authData.user.id}`))) return;

    const editorName = authData.user.user_metadata?.full_name || authData.user.email || 'Reviewer';
    const { data, error } = await sb
      .from('review_drafts')
      .upsert(
        {
          submission_version_id: versionId,
          reviewer_id: authData.user.id,
          draft_text: draftText,
          last_editor_name: editorName,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'submission_version_id,reviewer_id' }
      )
      .select('*')
      .single();

    if (error) return res.status(403).json({ error: sanitizeClientError(error, 'Draft save rejected.') });
    return res.json({
      draft: {
        submissionVersionId: data.submission_version_id,
        reviewerId: data.reviewer_id,
        draftText: data.draft_text,
        updatedByName: data.last_editor_name,
        updatedAt: data.updated_at,
      },
    });
  });

  // 9. Publish Review Decision ("Mark reviewed" or "Request revision") with Optional Grade & Stale-Version Protection
  app.post('/api/versions/:versionId/decision', async (req: Request, res: Response) => {
    const versionId = String(req.params.versionId);
    const { decision, grade, feedback, expectedLatestVersionNumber } = (req.body || {}) as {
      decision: ReviewDecisionType;
      grade?: string | null;
      feedback: string;
      expectedLatestVersionNumber?: number;
    };

    if (decision !== 'reviewed' && decision !== 'revision_requested') {
      return res.status(400).json({ error: 'Invalid review decision.' });
    }

    const gradeCheck = normalizeGradeInput(grade);
    if (!gradeCheck.valid) {
      return res.status(400).json({ error: gradeCheck.error });
    }

    const boundedFeedback = typeof feedback === 'string' ? feedback.slice(0, 10_000) : '';

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'auth_write', `demo:${actor.id}`))) return;
      const result = demoStore.publishReviewDecision({
        actor,
        versionId,
        decision,
        grade: gradeCheck.value,
        feedback: boundedFeedback,
        expectedLatestVersionNumber,
      });
      if (result.error) return res.status(result.statusCode || 400).json({ error: result.error });
      return res.status(201).json({
        decision: result.decisionRecord,
        submission: result.submission,
      });
    }

    if (!isValidUuid(versionId)) {
      return res.status(400).json({ error: 'Invalid version identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_write', `user:${authData.user.id}`))) return;

    const validation = validateReviewDecision(decision, boundedFeedback);
    if (!validation.valid) return res.status(400).json({ error: validation.error });

    const { data: ver, error: verErr } = await sb
      .from('submission_versions')
      .select('id, submission_id, version_number, submissions(latest_version_number)')
      .eq('id', versionId)
      .single();

    if (verErr || !ver) return res.status(404).json({ error: 'Submission version not found.' });
    const latestNum = Number((ver.submissions as unknown as { latest_version_number: number })?.latest_version_number ?? ver.version_number);

    if (ver.version_number < latestNum || (typeof expectedLatestVersionNumber === 'number' && expectedLatestVersionNumber < latestNum)) {
      return res.status(409).json({
        error: `Version ${latestNum} was submitted while you were reviewing Version ${ver.version_number}. Open Version ${latestNum} before updating status.`,
      });
    }

    const { data: createdDec, error: decErr } = await sb
      .from('review_decisions')
      .insert({
        submission_id: ver.submission_id,
        submission_version_id: ver.id,
        reviewer_id: authData.user.id,
        decision,
        grade: gradeCheck.value,
        feedback: boundedFeedback.trim() || 'Reviewed and approved with no revisions required.',
      })
      .select('*')
      .single();

    if (decErr) {
      void logSecurityEvent({
        req,
        eventType: 'review_decision_denied',
        outcome: 'denied',
        actorId: authData.user.id,
        targetId: versionId,
      });
      return res.status(403).json({ error: sanitizeClientError(decErr, 'Review decision rejected.') });
    }

    const { error: subUpdErr } = await sb
      .from('submissions')
      .update({ status: decision, updated_at: new Date().toISOString() })
      .eq('id', ver.submission_id);

    if (subUpdErr) {
      return res.status(500).json({ error: 'Failed to update submission status.' });
    }

    await sb
      .from('review_drafts')
      .delete()
      .eq('submission_version_id', ver.id);

    void logSecurityEvent({
      req,
      eventType: 'review_decision_published',
      outcome: 'allowed',
      actorId: authData.user.id,
      actorRole: 'reviewer',
      targetId: versionId,
      detail: { decision },
    });

    return res.status(201).json({ decision: createdDec });
  });

  // 10. Re-run Automated Similarity Check (Reviewer only)
  app.post('/api/versions/:versionId/similarity/rerun', async (req: Request, res: Response) => {
    const versionId = String(req.params.versionId);
    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'admin_mutation', `demo:${actor.id}`))) return;
      const result = demoStore.rerunSimilarity(actor, versionId);
      if (result.error) return res.status(result.statusCode || 400).json({ error: result.error });
      return res.json({ report: result.report });
    }

    if (!isValidUuid(versionId)) {
      return res.status(400).json({ error: 'Invalid version identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'admin_mutation', `user:${authData.user.id}`))) return;

    const serviceSb = createServiceRoleSupabaseClient();
    if (!serviceSb) {
      return res.status(501).json({ error: 'Server similarity worker is unavailable.' });
    }

    const { data: ver, error: verErr } = await sb
      .from('submission_versions')
      .select('id, assignment_id, student_id, original_filename, file_ext, storage_path, assignments(course_id)')
      .eq('id', versionId)
      .maybeSingle();

    if (verErr || !ver) {
      return res.status(403).json({ error: 'Submission version not found or access denied.' });
    }

    const courseId = (ver.assignments as unknown as { course_id?: string } | null)?.course_id;
    const { data: membership } = courseId
      ? await sb
          .from('course_memberships')
          .select('role')
          .eq('course_id', courseId)
          .eq('user_id', authData.user.id)
          .eq('role', 'reviewer')
          .maybeSingle()
      : { data: null };

    if (!membership) {
      return res.status(403).json({ error: 'Only assigned course reviewers can re-run similarity checks.' });
    }

    const { data: blob, error: dlErr } = await serviceSb.storage
      .from('lab-submissions')
      .download(String(ver.storage_path));

    if (dlErr || !blob) {
      return res.status(500).json({ error: 'Could not retrieve submission artifact.' });
    }

    const report = await runSupabaseSimilarityAnalysis({
      serviceSb,
      assignmentId: String(ver.assignment_id),
      versionId: String(ver.id),
      studentId: String(ver.student_id),
      fileExt: ver.file_ext as AcceptedFileType,
      filename: String(ver.original_filename),
      buffer: Buffer.from(await blob.arrayBuffer()),
    });

    if (!report) {
      return res.status(500).json({ error: 'Similarity analysis failed.' });
    }
    return res.json({ report });
  });

  // 11. Short-Lived Signed Preview / Download URL Issuance (Re-checks Authorization!)
  app.get('/api/versions/:versionId/signed-url', async (req: Request, res: Response) => {
    const versionId = String(req.params.versionId);
    const mode = req.query.mode === 'download' ? 'download' : 'preview';

    if (isDemoRequest(req)) {
      const actor = resolveDemoActor(demoStore, req);
      if (!actor) return res.status(401).json({ error: 'Unauthorized' });
      if (!(await enforceRateLimit(req, res, 'auth_read', `demo:${actor.id}`))) return;
      const file = demoStore.getAuthorizedFile(actor, versionId);
      if (!file) {
        return res.status(403).json({ error: 'You are not authorized to access this submission file.' });
      }
      const expiresAtMs = Date.now() + 5 * 60 * 1000;
      const signedToken = signFileToken({
        versionId,
        userId: actor.id,
        mode,
        exp: expiresAtMs,
      });
      return res.json({
        url: `/api/files/signed?token=${encodeURIComponent(signedToken)}`,
        filename: file.originalFilename,
        mimeType: file.mimeType,
        expiresAt: new Date(expiresAtMs).toISOString(),
        mode,
      });
    }

    if (!isValidUuid(versionId)) {
      return res.status(400).json({ error: 'Invalid version identifier.' });
    }

    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const sb = createRequestScopedSupabaseClient(token);
    if (!sb) return res.status(503).json({ error: 'Supabase not configured.' });

    const { data: authData } = await sb.auth.getUser(token);
    if (!authData.user) return res.status(401).json({ error: 'Invalid session.' });
    if (!(await enforceRateLimit(req, res, 'auth_read', `user:${authData.user.id}`))) return;

    const { data: ver, error: verErr } = await sb
      .from('submission_versions')
      .select('storage_path, original_filename, mime_type')
      .eq('id', versionId)
      .maybeSingle();

    if (verErr || !ver) {
      void logSecurityEvent({
        req,
        eventType: 'storage_signed_url_denied',
        outcome: 'denied',
        actorId: authData.user.id,
        targetId: versionId,
      });
      return res.status(403).json({ error: 'Not authorized to access this submission file.' });
    }

    const downloadFilename = sanitizeFilename(String(ver.original_filename));
    const { data: signed, error: signErr } = await sb.storage
      .from('lab-submissions')
      .createSignedUrl(ver.storage_path, 300, {
        download: mode === 'download' ? downloadFilename : undefined,
      });

    if (signErr || !signed) {
      return res.status(403).json({ error: sanitizeClientError(signErr, 'Could not issue signed URL.') });
    }

    void logSecurityEvent({
      req,
      eventType: 'storage_signed_url_issued',
      outcome: 'allowed',
      actorId: authData.user.id,
      targetId: versionId,
      detail: { mode },
    });

    return res.json({
      url: signed.signedUrl,
      filename: downloadFilename,
      mimeType: ver.mime_type,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      mode,
    });
  });

  // 12. Stream Verified Signed File (Demo Storage, strict path confinement + sandbox CSP)
  app.get('/api/files/signed', (req: Request, res: Response) => {
    const rawToken = String(req.query.token || '');
    const verified = verifyFileToken(rawToken);
    if (!verified) {
      return res.status(403).json({ error: 'Signed file link is invalid or has expired.' });
    }
    const actor = demoStore.getUserById(verified.userId);
    if (!actor) return res.status(403).json({ error: 'Unauthorized' });

    const file = demoStore.getAuthorizedFile(actor, verified.versionId);
    if (!file) return res.status(403).json({ error: 'Access denied.' });

    const resolvedPath = path.resolve(file.diskPath);
    if (!resolvedPath.startsWith(demoStore.storageDir + path.sep) || !fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: 'File artifact unavailable.' });
    }

    const isPdf = file.mimeType === 'application/pdf';
    const disposition = verified.mode === 'download' || !isPdf ? 'attachment' : 'inline';
    const safeFilename = sanitizeFilename(file.originalFilename).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', isPdf ? 'application/pdf' : 'application/zip');
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (disposition === 'inline') {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
    } else {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'");
    }
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    fs.createReadStream(resolvedPath).pipe(res);
  });

  // Structured error handler (handles oversized bodies & avoids stack trace leaks)
  app.use('/api', (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number; statusCode?: number })?.status ||
      (err as { statusCode?: number })?.statusCode ||
      500;
    const errType = (err as { type?: string })?.type;
    if (errType === 'entity.too.large' || status === 413) {
      res.status(413).json({ error: 'Request payload exceeds the maximum allowed size.' });
      return;
    }
    if (status === 400 && errType === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON payload.' });
      return;
    }
    void logSecurityEvent({
      req,
      eventType: 'unhandled_api_error',
      outcome: 'error',
      detail: { status, correlationId: getCorrelationId(req) },
    });
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: status < 500 ? sanitizeClientError(err, 'Invalid request.') : 'Internal server error.',
      requestId: getCorrelationId(req),
    });
  });

  return { app, demoStore };
}
