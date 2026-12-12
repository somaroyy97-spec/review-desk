import type { Response } from 'express';
import { createServiceRoleSupabaseClient } from './supabaseServer.js';
import { hashIdentifier } from './security.js';

export type RateLimitCategory =
  | 'auth_login_failed'
  | 'auth_login_ip'
  | 'auth_register'
  | 'auth_reset'
  | 'auth_reset_ip'
  | 'auth_read'
  | 'auth_write'
  | 'submission_create'
  | 'file_upload'
  | 'search_query'
  | 'admin_mutation'
  | 'ai_call';

export interface RateLimitPolicy {
  windowSeconds: number;
  maxRequests: number;
  failClosed: boolean;
}

export const RATE_LIMIT_POLICIES: Record<RateLimitCategory, RateLimitPolicy> = {
  auth_login_failed: { windowSeconds: 15 * 60, maxRequests: 5, failClosed: true },
  auth_login_ip: { windowSeconds: 15 * 60, maxRequests: 25, failClosed: true },
  auth_register: { windowSeconds: 60 * 60, maxRequests: 3, failClosed: true },
  auth_reset: { windowSeconds: 60 * 60, maxRequests: 3, failClosed: true },
  auth_reset_ip: { windowSeconds: 60 * 60, maxRequests: 10, failClosed: true },
  auth_read: { windowSeconds: 60, maxRequests: 120, failClosed: false },
  auth_write: { windowSeconds: 60, maxRequests: 30, failClosed: true },
  submission_create: { windowSeconds: 10 * 60, maxRequests: 10, failClosed: true },
  file_upload: { windowSeconds: 10 * 60, maxRequests: 10, failClosed: true },
  search_query: { windowSeconds: 60, maxRequests: 30, failClosed: false },
  admin_mutation: { windowSeconds: 60, maxRequests: 20, failClosed: true },
  ai_call: { windowSeconds: 60, maxRequests: 10, failClosed: true },
};

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetEpochSeconds: number;
  degraded?: boolean;
}

interface MemoryBucket {
  windowStartMs: number;
  count: number;
}

const MEMORY_BUCKETS = new Map<string, MemoryBucket>();

function pruneMemoryBucketsIfNeeded(nowMs: number) {
  if (MEMORY_BUCKETS.size < 2000) return;
  for (const [k, bucket] of MEMORY_BUCKETS.entries()) {
    if (nowMs - bucket.windowStartMs > 60 * 60 * 1000) {
      MEMORY_BUCKETS.delete(k);
    }
  }
}

export function checkMemoryRateLimit(bucketKey: string, policy: RateLimitPolicy, nowMs = Date.now()): RateLimitDecision {
  pruneMemoryBucketsIfNeeded(nowMs);
  const windowMs = policy.windowSeconds * 1000;
  const existing = MEMORY_BUCKETS.get(bucketKey);

  if (!existing || existing.windowStartMs + windowMs <= nowMs) {
    MEMORY_BUCKETS.set(bucketKey, { windowStartMs: nowMs, count: 1 });
    return {
      allowed: true,
      limit: policy.maxRequests,
      remaining: Math.max(0, policy.maxRequests - 1),
      retryAfterSeconds: policy.windowSeconds,
      resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
    };
  }

  existing.count += 1;
  const resetMs = existing.windowStartMs + windowMs;
  return {
    allowed: existing.count <= policy.maxRequests,
    limit: policy.maxRequests,
    remaining: Math.max(0, policy.maxRequests - existing.count),
    retryAfterSeconds: Math.max(1, Math.ceil((resetMs - nowMs) / 1000)),
    resetEpochSeconds: Math.ceil(resetMs / 1000),
  };
}

export function resetMemoryRateLimit(bucketKey: string): void {
  MEMORY_BUCKETS.delete(bucketKey);
}

export function buildBucketKey(category: RateLimitCategory, rawIdentifier: string): string {
  return `${category}:${hashIdentifier(rawIdentifier)}`;
}

/**
 * Distributed atomic rate limiter backed by PostgreSQL (`public.check_rate_limit`).
 * Falls back to in-memory limiter only when Supabase service role is not configured (demo/local tests).
 */
export async function consumeRateLimit(params: {
  category: RateLimitCategory;
  identifier: string;
  useDistributed?: boolean;
}): Promise<RateLimitDecision> {
  const policy = RATE_LIMIT_POLICIES[params.category];
  const bucketKey = buildBucketKey(params.category, params.identifier);

  const serviceSb = params.useDistributed === false ? null : createServiceRoleSupabaseClient();
  if (!serviceSb) {
    return checkMemoryRateLimit(bucketKey, policy);
  }

  try {
    const { data, error } = await serviceSb.rpc('check_rate_limit', {
      p_bucket_key: bucketKey,
      p_window_seconds: policy.windowSeconds,
      p_max_requests: policy.maxRequests,
    });

    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) {
      if (policy.failClosed) {
        return {
          allowed: false,
          limit: policy.maxRequests,
          remaining: 0,
          retryAfterSeconds: 30,
          resetEpochSeconds: Math.ceil(Date.now() / 1000) + 30,
          degraded: true,
        };
      }
      return checkMemoryRateLimit(bucketKey, policy);
    }

    return {
      allowed: Boolean(row.allowed),
      limit: policy.maxRequests,
      remaining: Number(row.remaining ?? 0),
      retryAfterSeconds: Number(row.retry_after_seconds ?? policy.windowSeconds),
      resetEpochSeconds: Math.ceil(Date.parse(String(row.reset_at)) / 1000),
    };
  } catch {
    if (policy.failClosed) {
      return {
        allowed: false,
        limit: policy.maxRequests,
        remaining: 0,
        retryAfterSeconds: 30,
        resetEpochSeconds: Math.ceil(Date.now() / 1000) + 30,
        degraded: true,
      };
    }
    return checkMemoryRateLimit(bucketKey, policy);
  }
}

export async function clearRateLimit(category: RateLimitCategory, identifier: string, useDistributed = true): Promise<void> {
  const bucketKey = buildBucketKey(category, identifier);
  resetMemoryRateLimit(bucketKey);
  if (!useDistributed) return;
  const serviceSb = createServiceRoleSupabaseClient();
  if (!serviceSb) return;
  try {
    await serviceSb.rpc('reset_rate_limit', { p_bucket_key: bucketKey });
  } catch {
    // non-fatal
  }
}

export async function peekRateLimit(params: {
  category: RateLimitCategory;
  identifier: string;
  useDistributed?: boolean;
}): Promise<RateLimitDecision> {
  const policy = RATE_LIMIT_POLICIES[params.category];
  const bucketKey = buildBucketKey(params.category, params.identifier);
  const nowMs = Date.now();
  const windowMs = policy.windowSeconds * 1000;

  const serviceSb = params.useDistributed === false ? null : createServiceRoleSupabaseClient();
  if (!serviceSb) {
    const existing = MEMORY_BUCKETS.get(bucketKey);
    if (!existing || existing.windowStartMs + windowMs <= nowMs) {
      return {
        allowed: true,
        limit: policy.maxRequests,
        remaining: policy.maxRequests,
        retryAfterSeconds: policy.windowSeconds,
        resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
      };
    }
    const resetMs = existing.windowStartMs + windowMs;
    const allowed = existing.count < policy.maxRequests;
    return {
      allowed,
      limit: policy.maxRequests,
      remaining: Math.max(0, policy.maxRequests - existing.count),
      retryAfterSeconds: Math.max(1, Math.ceil((resetMs - nowMs) / 1000)),
      resetEpochSeconds: Math.ceil(resetMs / 1000),
    };
  }

  try {
    const { data, error } = await serviceSb
      .from('rate_limit_buckets')
      .select('window_start, request_count')
      .eq('bucket_key', bucketKey)
      .maybeSingle();

    if (error) {
      if (policy.failClosed) {
        return {
          allowed: false,
          limit: policy.maxRequests,
          remaining: 0,
          retryAfterSeconds: 30,
          resetEpochSeconds: Math.ceil(nowMs / 1000) + 30,
          degraded: true,
        };
      }
      return {
        allowed: true,
        limit: policy.maxRequests,
        remaining: policy.maxRequests,
        retryAfterSeconds: policy.windowSeconds,
        resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
      };
    }

    if (!data) {
      return {
        allowed: true,
        limit: policy.maxRequests,
        remaining: policy.maxRequests,
        retryAfterSeconds: policy.windowSeconds,
        resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
      };
    }

    const windowStartMs = Date.parse(String(data.window_start));
    const resetMs = windowStartMs + windowMs;
    if (resetMs <= nowMs) {
      return {
        allowed: true,
        limit: policy.maxRequests,
        remaining: policy.maxRequests,
        retryAfterSeconds: policy.windowSeconds,
        resetEpochSeconds: Math.ceil((nowMs + windowMs) / 1000),
      };
    }

    const count = Number(data.request_count ?? 0);
    return {
      allowed: count < policy.maxRequests,
      limit: policy.maxRequests,
      remaining: Math.max(0, policy.maxRequests - count),
      retryAfterSeconds: Math.max(1, Math.ceil((resetMs - nowMs) / 1000)),
      resetEpochSeconds: Math.ceil(resetMs / 1000),
    };
  } catch {
    return {
      allowed: !policy.failClosed,
      limit: policy.maxRequests,
      remaining: policy.failClosed ? 0 : policy.maxRequests,
      retryAfterSeconds: 30,
      resetEpochSeconds: Math.ceil(nowMs / 1000) + 30,
      degraded: policy.failClosed,
    };
  }
}

export function applyRateLimitHeaders(res: Response, decision: RateLimitDecision): void {
  res.setHeader('X-RateLimit-Limit', String(decision.limit));
  res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
  res.setHeader('X-RateLimit-Reset', String(decision.resetEpochSeconds));
  if (!decision.allowed) {
    res.setHeader('Retry-After', String(decision.retryAfterSeconds));
  }
}
