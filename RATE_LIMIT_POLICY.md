# Rate Limit Policy — Review Desk

Rate limiting is implemented in [src/server/rateLimiter.ts](src/server/rateLimiter.ts) and backed by the atomic PostgreSQL function `public.check_rate_limit` in [supabase/migrations/009_security_audit_and_rate_limits.sql](supabase/migrations/009_security_audit_and_rate_limits.sql).

## Architecture

1. **Distributed Atomic Store (Production)**: When Supabase is configured (`createServiceRoleSupabaseClient()`), counters are stored in `public.rate_limit_buckets` (`bucket_key text primary key`, `window_start timestamptz`, `request_count integer`) using `INSERT ... ON CONFLICT (bucket_key) DO UPDATE` inside PostgreSQL so concurrent Vercel Serverless instances share consistent fixed-window state with zero race conditions.
2. **Pre-Auth Account Cooldown (`peekRateLimit`)**: `/api/auth/login` inspects `auth_login_failed` *before* calling `signInWithPassword` so locked accounts do not continue triggering upstream authentication attempts; successful authentication clears the failure counter (`public.reset_rate_limit`).
3. **Identifier Privacy**: Bucket keys combine category names with truncated SHA-256 hashes (`hashIdentifier`) of account emails, user UUIDs, or trusted client IPs so raw PII does not accumulate in database bucket keys.
4. **Trusted Client IP Extraction**: `getTrustedClientIp` prioritizes Vercel platform headers (`x-vercel-forwarded-for`, `x-real-ip`) or socket `req.ip` rather than trusting unverified `X-Forwarded-For` hops blindly.
5. **Response Headers**: Every rate-limited check applies `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. Exceeded limits return HTTP `429` with `Retry-After` (in seconds).
6. **Fail-Closed Behavior**: Auth, writes, uploads, submissions, and admin mutations are configured `failClosed: true` — returning HTTP `503` if distributed rate-limit persistence fails unexpectedly — whereas read/search policies degrade safely (`failClosed: false`).

## Configured Policy Table

| Category | Key Scope | Window | Max Requests | Fail Closed | Applied Endpoints |
| --- | --- | --- | --- | --- | --- |
| `auth_login_failed` | Account (`acct:<email>`) | 15 minutes (`900s`) | 5 | Yes | `POST /api/auth/login` (peek before auth + increment on failed attempt) |
| `auth_login_ip` | Client IP (`ip:<addr>`) | 15 minutes (`900s`) | 25 | Yes | `POST /api/auth/login` |
| `auth_register` | Client IP (`ip:<addr>`) | 1 hour (`3600s`) | 3 | Yes | `POST /api/auth/register` |
| `auth_reset` | Account (`acct:<email>`) | 1 hour (`3600s`) | 3 | Yes | `POST /api/auth/reset-password` |
| `auth_reset_ip` | Client IP (`ip:<addr>`) | 1 hour (`3600s`) | 10 | Yes | `POST /api/auth/reset-password` |
| `auth_read` | Authenticated User ID | 1 minute (`60s`) | 120 | No | `/api/me`, `/api/student/assignments`, `/api/reviewer/*`, `/api/submissions/:id`, `/api/versions/:id/signed-url` |
| `auth_write` | Authenticated User ID | 1 minute (`60s`) | 30 | Yes | `PUT /api/versions/:id/draft`, `POST /api/versions/:id/decision` |
| `submission_create` | Authenticated User ID | 10 minutes (`600s`) | 10 | Yes | `POST /api/assignments/:id/submissions` |
| `file_upload` | Authenticated User ID | 10 minutes (`600s`) | 10 | Yes | `POST /api/assignments/:id/submissions` (paired with 15 MB max file & 100 MB student quota) |
| `search_query` | Authenticated User ID | 1 minute (`60s`) | 30 | No | `GET /api/reviewer/queue` when `?q=` filter is supplied |
| `admin_mutation` | Reviewer / Admin User ID | 1 minute (`60s`) | 20 | Yes | `POST /api/reviewer/assignments`, `PUT /api/reviewer/assignments/:id` |
| `ai_call` | Authenticated User ID | 1 minute (`60s`) | 10 | Yes | `POST /api/versions/:id/similarity/rerun` |
