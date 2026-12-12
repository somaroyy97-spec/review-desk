# Security Audit Report — Review Desk (Course Ledger)

**Auditor Role**: Principal Application Security Engineer & PostgreSQL/Cloud Architect  
**Reference Standards**: OWASP Top 10 (2021), OWASP API Security Top 10 (2023), OWASP ASVS Level 2 & selective Level 3 controls, CWE Top 25, Cloudflare `security-audit-skill` methodology, Supabase/PostgreSQL/React/Vercel security best practices.

---

## Executive Summary

A full codebase, database schema, Supabase Storage, WebSocket, PWA, and deployment security audit of **Review Desk** identified critical and high-severity risks around client-side JWT token handling, lack of distributed rate limiting across serverless instances, missing brute-force cooldowns on authentication, permissive ZIP archive extraction (Zip-Slip / decompression bomb exposure), unauthenticated WebSocket presence/room-join trust, and incomplete HTTP security/CSP/CSRF protections.

All identified application, database, and deployment hardening controls have been implemented directly in the repository, backed by Supabase migrations `005`–`009`, automated security regression tests, and CI checks. **No application claim of "100% security" is made**; infrastructure controls requiring paid GitHub/Vercel enterprise tiers (e.g., Enterprise WAF/Push Protection if unavailable on Free plan) are documented explicitly as remaining external actions.

---

## Findings & Remediations

### FIND-01 — High — Browser-Accessible Auth Tokens & Missing Server-Managed HttpOnly Session Cookies
- **Affected Component**: `src/lib/supabaseClient.ts`, `src/lib/apiClient.ts`, `src/server/app.ts`, `src/App.tsx`, `src/components/AppDialogs.tsx`
- **Vulnerability Category**: OWASP A07:2021 (Identification & Authentication Failures) / CWE-922 / ASVS V3.4
- **Root Cause**: Authentication occurred directly from browser JS with persisted Supabase session tokens readable by client scripts via storage, paired with missing server-side login/refresh/logout BFF endpoints, CSRF checks, and brute-force pre-checks.
- **Potential Impact**: Any XSS or third-party script execution could exfiltrate refresh/access tokens; automated password-guessing attacks against Supabase Auth lacked application-level throttling or lockout controls.
- **Remediation Implemented**: Added BFF routes (`POST /api/auth/login`, `/api/auth/logout`, `/api/auth/refresh`, `/api/auth/reset-password`, `/api/auth/register` blocked with `403`) in `src/server/app.ts` and `src/server/security.ts`. Session tokens are issued as `HttpOnly`, `SameSite=Lax`, `Secure` (HTTPS) cookies (`rd_at`, `rd_rt`); `supabaseClient` enforces `persistSession: false`; cookie-backed mutations require `X-ReviewDesk-Client: 1` plus same-origin validation.
- **Verification Evidence**: `verify-security-live.ts` confirmed `HttpOnly`/`SameSite=Lax` cookies, cookie-only `/api/me` auth, `403` CSRF block when header omitted, and clean logout cookie clearing. Automated test `src/lib/security.test.ts` verified CSRF rejection.
- **Remaining Risk**: Supabase Realtime keeps a short-lived in-memory access token (`realtimeToken`) for authenticated socket subscriptions; XSS defense via strict CSP minimizes script injection surface.

### FIND-02 — High — Missing Distributed Rate Limiting Across Serverless Functions
- **Affected Component**: `src/server/rateLimiter.ts`, `src/server/app.ts`, `supabase/migrations/009_security_audit_and_rate_limits.sql`
- **Vulnerability Category**: OWASP API4:2023 (Unrestricted Resource Consumption) / CWE-307 / CWE-770
- **Root Cause**: API routes previously had no shared rate-limit store across Vercel Serverless invocations; in-memory counters reset per cold start and failed to protect login, password reset, uploads, search, or AI/similarity reruns.
- **Potential Impact**: Credential stuffing, password-reset spam, upload storage exhaustion, and expensive CPU/similarity endpoint abuse.
- **Remediation Implemented**: Created atomic PostgreSQL fixed-window limiter `public.check_rate_limit` on `public.rate_limit_buckets` (`009_security_audit_and_rate_limits.sql`), integrated across 12 policy buckets in `src/server/rateLimiter.ts` with `X-RateLimit-*` + `Retry-After` headers, `peekRateLimit` pre-login brute-force cooldown (5 failed attempts / 15 min), and fail-closed `503` protection on auth/write endpoints.
- **Verification Evidence**: `verify-security-live.ts` triggered 5 bad logins (`401`) against PostgreSQL and verified the 6th failed attempt returned HTTP `429` with `Retry-After: 901`, `X-RateLimit-Limit: 5`, and `X-RateLimit-Remaining: 0`. Unit test verifies threshold & `Retry-After` calculation.
- **Remaining Risk**: Fixed-window bursts at boundary edges can briefly permit up to 2x limit; sufficient for student-scale traffic without paid Redis clusters.

### FIND-03 — High — Zip-Slip Path Traversal & Unbounded ZIP Decompression (DoS)
- **Affected Component**: `src/lib/similarity.ts` (`inspectAndExtractZip`), `src/server/app.ts`
- **Vulnerability Category**: OWASP A03:2021 / CWE-22 (Path Traversal) / CWE-409 (Improper Handling of Highly Compressed Data)
- **Root Cause**: Uploaded `.zip` archives were extracted without rejecting relative traversal paths (`../`), absolute paths, backslashes, excessive file counts, or high decompression ratios.
- **Potential Impact**: Decompression bombs exhausting Node/serverless memory (`OOM`) and downstream unsafe archive path handling.
- **Remediation Implemented**: Added `isSafeArchiveEntryPath` and strict limits (`MAX_ZIP_ENTRIES = 200`, `MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 2 MB`, `MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 20 MB`, total uncompressed preview check) rejecting hostile archives cleanly with HTTP `400`.
- **Verification Evidence**: Unit test `'Rejects Zip-Slip traversal paths and oversized ZIP entries'` in `src/lib/security.test.ts` passed (`26/26` total tests passing).
- **Remaining Risk**: Advanced polyglot detection/antivirus scanning (e.g., ClamAV sidecar) is not deployed due to serverless runtime constraints; mitigations rely on strict magic bytes, extension allowlists, sandboxed CSP downloads, and private storage isolation.

### FIND-04 — High — Missing PostgreSQL Row-Level Reviewer Policies & Over-Broad Function Privileges
- **Affected Component**: `supabase/migrations/005_rls_and_rpc_fixes.sql`, `006_schema_grants.sql`, `007_fix_receipt_gen.sql`, `008_reviewer_profile_visibility.sql`
- **Vulnerability Category**: OWASP API1:2023 (BOLA) & API5:2023 (BFLA) / CWE-284 / CWE-862
- **Root Cause**: Earlier schema lacked explicit reviewer `UPDATE` policy on `submissions`, reviewer `DELETE` policy on `review_drafts`, role-caller course guard inside `finalize_submission_version`, and explicit revocation of `admin_provision_course_member` from `authenticated`/`anon`.
- **Potential Impact**: Unauthorized RPC calls or blocked reviewer updates/draft cleanup; risk of privilege escalation if administrative RPCs remained executable by `PUBLIC`.
- **Remediation Implemented**: Applied migrations `005`–`008` tightening grants in `006_schema_grants.sql`, scoping `admin_provision_course_member` to `service_role`, adding fixed `search_path = public, extensions` with `gen_random_uuid()`, and enforcing non-recursive reviewer visibility helper `is_reviewer_visible_to_caller`.
- **Verification Evidence**: `verify-workflow.ts` tested Student A attempting `admin_provision_course_member` (`error` returned), `/api/reviewer/queue` (`403`), and Student B querying Student A rows/storage directly via Supabase client (`0` rows/files returned).
- **Remaining Risk**: Service-role env key remains superuser over RLS by design and is confined strictly to server modules (`supabaseServer.ts`).

### FIND-05 — Medium-High — WebSocket CSWSH & Unverified Room Identity (`server.ts`)
- **Affected Component**: `server.ts`
- **Vulnerability Category**: CWE-1385 (Missing Origin Validation in WebSockets) / CWE-287
- **Root Cause**: Local collaborative WebSocket server accepted upgrades without validating the `Origin` header, bounded payload size, or verified user role when joining review rooms.
- **Potential Impact**: Cross-Site WebSocket Hijacking (CSWSH) or unauthorized student access to live reviewer feedback drafts in stateful Node hosting.
- **Remediation Implemented**: Added `getAllowedOrigins(req)` origin validation on `upgrade`, `maxPayload: 64 * 1024`, and verified `demoStore.getUserById(userId)?.role === 'reviewer'` in `room:join`; disabled WS attempts cleanly in serverless (`wsEnabled: !process.env.VERCEL`).
- **Verification Evidence**: Verified in code inspection (`server.ts`) and browser demo verification (zero WebSocket errors on local/serverless transitions).
- **Remaining Risk**: Real Supabase live mode routes collaborative drafts cleanly through RLS-protected `review_drafts` + Supabase Realtime channels rather than local demo WS rooms.

### FIND-06 — Medium — Missing Security Headers, Strict CSP, Open-Redirect Validation & Malformed Filename Crash Risk
- **Affected Component**: `src/server/security.ts`, `src/server/app.ts`, `vercel.json`, `public/offline.html`
- **Vulnerability Category**: OWASP A05:2021 (Security Misconfiguration) / CWE-601 / CWE-1021 / CWE-693
- **Root Cause**: Missing `Content-Security-Policy`, `X-Frame-Options`, `Permissions-Policy`, `COOP`, `HSTS`, `Cache-Control: private, no-store` on `/api/*`; inline `onclick` handler in `public/offline.html`; unvalidated `redirectTo` on password reset; unguarded `decodeURIComponent(req.headers['x-file-name'])` capable of throwing `URIError`; Vite production source maps enabled by default.
- **Potential Impact**: Open redirects on reset emails, framing/clickjacking, unhandled 500 crashes on malformed headers, proxy caching of private feedback, and readable client JS maps.
- **Remediation Implemented**: Added `securityHeadersMiddleware`, `corsAndCsrfMiddleware`, `safeDecodeHeaderFilename`, `validateCallbackRedirectUrl`, `vite.config.ts` `build.sourcemap: false`, static event listener in `public/offline.html`, and strict `SAMEORIGIN` override scoped exclusively to signed inline PDF previews.
- **Verification Evidence**: `src/lib/security.test.ts` + `verify-security-live.ts` confirmed headers, `//evil.example.com` & `https://evil.example.com` rejection (`400`), malformed `%E0%A4%A` safe fallback, and zero `.map` files in `dist/`.
- **Remaining Risk**: None within application code scope (`vite-plugin-pwa` workbox moderate advisories tracked separately below).

### FIND-07 — Medium — Missing Per-Student Storage Quota, Append-Only Audit Log, & Production Demo Disable Flag
- **Affected Component**: `src/server/app.ts`, `supabase/migrations/009_security_audit_and_rate_limits.sql`, `.env.example`
- **Vulnerability Category**: OWASP A09:2021 (Logging & Monitoring Failures) / CWE-770
- **Root Cause**: No server-side security audit table (`security_audit_logs`), no per-student cumulative byte quota (`100 MB`), and no switch to disable public demo endpoints in strict production builds.
- **Potential Impact**: Audit blind spots during abuse incidents and unbounded student storage uploads within bucket limits.
- **Remediation Implemented**: Added `public.security_audit_logs` with `prevent_security_audit_mutation()` immutability trigger, structured PII-redacted `logSecurityEvent`, `100 MB` `MAX_STUDENT_STORAGE_BYTES` enforcement on upload, and `DISABLE_PUBLIC_DEMO` environment toggle.
- **Verification Evidence**: SQL migration `009` applied on live Supabase project; security tests logged structured audit JSON without leaking tokens or passwords.
- **Remaining Risk**: `npm audit --audit-level=high` reports 0 High/Critical vulnerabilities, while 4 Moderate advisories remain inside dev-time `workbox-build -> glob/minimatch` (`vite-plugin-pwa` dependency chain; resolving would require `--force` downgrade to breaking `1.1.0`).

### FIND-08 — Low / Informational — GitHub & Supabase Account-Level Protections Outside Codebase
- **Affected Component**: GitHub repo settings & Vercel Dashboard settings
- **Root Cause**: Branch protection rules, GitHub Push Protection, and Vercel Preview Deployment Protection are console/account controls outside Git files.
- **Remediation Implemented**: Added [`.github/workflows/security-ci.yml`](file:///c:/Users/chakr/Downloads/review-desk/.github/workflows/security-ci.yml) and [`.github/dependabot.yml`](file:///c:/Users/chakr/Downloads/review-desk/.github/dependabot.yml).
- **External Action Required**: Repository owner should verify main-branch protection & enable secret-scanning/preview protection in GitHub and Vercel dashboards as available on plan tier.

---

## Acceptance Checklist Status

- [x] No private API keys or credentials in browser bundles (`dist/` verified)
- [x] Zero secrets committed in Git history or `.env.example`
- [x] Supabase RLS verified using separate signed-in accounts (`Student A`, `Student B`, `Reviewer`)
- [x] Private storage bucket `lab-submissions` and short-lived authorized downloads verified
- [x] Distributed atomic PostgreSQL rate limiting (`public.check_rate_limit`) verified live (`429 + Retry-After`)
- [x] Server-side authentication & RBAC enforcement verified (`HttpOnly` cookies + `403` BOLA/BFLA guards)
- [x] Privilege escalation attempts rejected (`admin_provision_course_member`, `/api/auth/register`, `/api/reviewer/*`)
- [x] Immutable submission version history protected (`prevent_submission_version_mutation` + idempotency)
- [x] Dependency & secret scans clean at High/Critical threshold (`npm audit --audit-level=high`)
- [x] HTTP security headers & strict CSP verified
- [x] PWA private-data caching prevented (`NetworkOnly` rules & cache cleanup on logout)
- [x] Vite dev lazy-split crash on `LazyPdfPreview` discovered during browser verification and fixed cleanly (`ReviewerSubmissionWorkspace.tsx`)
