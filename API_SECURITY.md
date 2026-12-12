# API Security Reference — Review Desk

Every API endpoint is served via Express (`src/server/app.ts`) locally (`server.ts`) and on Vercel Serverless (`api/index.ts`), fronted by global middleware for correlation IDs (`X-Request-Id`), security headers (`CSP`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, `COOP`, `HSTS` on HTTPS), origin-validated CORS, cookie CSRF validation (`X-ReviewDesk-Client: 1` for cookie-authenticated mutations), `Cache-Control: private, no-store, max-age=0`, and safe error serialization.

## HTTP Endpoint Inventory

| Method & Path | Auth Required | Role & Ownership Check | Rate Limit Category | Input / Payload Controls |
| --- | --- | --- | --- | --- |
| `GET /api/config` | Public | None (never exposes private keys; demo catalog omitted if `DISABLE_PUBLIC_DEMO=true` & Supabase configured) | Edge/platform default | Read-only configuration flags |
| `POST /api/auth/login` | Public (unauthenticated) | Verifies email + password against Supabase Auth; pre-checks failed-login cooldown before upstream auth call | `auth_login_ip`, `auth_login_failed` (cleared on success) | Valid email (<=254 chars), password (<=512 chars); sets `HttpOnly`, `SameSite=Lax`, `Secure` (HTTPS) `rd_at` / `rd_rt` cookies |
| `POST /api/auth/logout` | Optional session / CSRF header if cookie | Revokes Supabase session & clears `rd_at` / `rd_rt` cookies | Standard CSRF + global headers | Clears auth cookies unconditionally |
| `POST /api/auth/refresh` | Valid `rd_rt` refresh cookie | Exchanges refresh cookie via Supabase Auth and rotates cookies | Standard CSRF + Supabase Auth | Returns `{ realtimeToken }` in memory only |
| `POST /api/auth/reset-password` | Public | Generic response prevents account enumeration | `auth_reset_ip`, `auth_reset` | Email syntax check; `validateCallbackRedirectUrl` against allowed origins (blocks open redirects) |
| `POST /api/auth/register` | Disabled (`403`) | Self-registration rejected (accounts & course roles provisioned administratively) | `auth_register` | Logs `auth_register_blocked` audit event |
| `GET /api/me` | Authenticated | Resolves user profile from verified session / refresh cookie; checks `profiles` + `course_memberships` | `auth_read` | Never trusts client-sent user ID or role in live mode |
| `GET /api/student/assignments` | Authenticated | Student/enrolled user; scoped to enrolled courses & caller's own submissions (`RLS` + `.eq('student_id', actor.id)`) | `auth_read` | Returns enrolled assignments, latest status, versions, and published decisions only |
| `GET /api/reviewer/assignments` | Authenticated + `reviewer` | Must have `reviewer` role and assigned courses | `auth_read` | Non-reviewers receive `403` |
| `POST /api/reviewer/assignments` | Authenticated + `reviewer` | Must be `reviewer` enrolled as reviewer in target `courseId` | `admin_mutation` | UUID check (`courseId`), `validateAssignmentPayload`, due date ISO check, deadline policy validation |
| `PUT /api/reviewer/assignments/:assignmentId` | Authenticated + `reviewer` | Must be reviewer for assignment's course | `admin_mutation` | UUID check (`assignmentId`), validated assignment fields |
| `GET /api/reviewer/queue` | Authenticated + `reviewer` | Scoped to reviewer's assigned courses; supports filter params | `auth_read` (or `search_query` when search `q` present) | Sanitizes/bounds search query; returns latest version summary |
| `GET /api/reviewer/export-csv` | Authenticated + `reviewer` | Scoped to reviewer's assigned courses | `auth_read` | Formula-injection sanitization (`csvExport.ts`), RFC 4180 CSV escaping, UTF-8 BOM, attachment download |
| `GET /api/submissions/:submissionId` | Authenticated | Student owner of submission **or** reviewer for assignment's course (students receive `reviewDraft = null`, `similarityReport = null`) | `auth_read` | UUID validation; rejects other students (`403`) and unassigned reviewers (`403`) |
| `POST /api/assignments/:assignmentId/submissions` | Authenticated | Enrolled course student (live Supabase checks course membership in RPC & route) | `submission_create`, `file_upload` | Raw parser <=15.5 MB; extension & magic-byte validation (`PDF`/`ZIP`); Zip-Slip & ZIP bomb inspection; 100 MB per-student storage quota; SHA-256 integrity hash; idempotency key deduplication; cleans up uploaded object if DB finalize fails |
| `PUT /api/versions/:versionId/draft` | Authenticated + `reviewer` | Must be reviewer for submission's course | `auth_write` | UUID check; draft length bounded by 512 KB JSON body limit |
| `POST /api/versions/:versionId/decision` | Authenticated + `reviewer` | Must be reviewer for submission's course | `auth_write` | UUID check; `validateReviewDecision` (feedback required on revision request); `expectedLatestVersionNumber` concurrency guard (`409` if newer version exists); normalized grade cap (`<=20` chars) |
| `POST /api/versions/:versionId/similarity/rerun` | Authenticated + `reviewer` | Must be reviewer for submission's course | `ai_call` | UUID check; ZIP bomb/PDF extraction guards; bounded corpus comparison |
| `GET /api/versions/:versionId/signed-url` | Authenticated | Student owner (`submission.student_id === actor.id`) or assigned course reviewer | `auth_read` | Short-lived 180s signed URL (`Supabase Storage` in live mode; HMAC-SHA256 expiring token in demo mode) |
| `GET /api/files/signed` | Valid signed HMAC token | Re-verifies HMAC signature, expiration, actor existence, and file authorization | Token-gated read | Confines read inside `demoStore.storageDir`; `X-Content-Type-Options: nosniff`; ZIP/downloads forced `attachment` with `sandbox; default-src 'none'; frame-ancestors 'none'`; inline PDF previews scoped to `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` |

## WebSocket Endpoint (`/ws`, non-serverless `server.ts`)

- Validates `Origin` header on HTTP `upgrade` against `getAllowedOrigins(req)` (CSWSH defense).
- Enforces `maxPayload: 64 * 1024`.
- Verifies `room:join` user via `demoStore.getUserById` and requires `user.role === 'reviewer'`; disabled automatically in serverless deployments (`wsEnabled: !process.env.VERCEL`).
