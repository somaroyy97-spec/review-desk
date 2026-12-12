# Threat Model — Review Desk

## 1. System Scope & Assets

Review Desk is a coursework submission and collaborative review portal built with React + Vite (frontend PWA), Express (local + Vercel Serverless `/api/index`), WebSockets (local/stateful reviewer co-drafting), Supabase Auth, Supabase PostgreSQL, and Supabase private Object Storage.

### High-Value Assets

| Asset | Sensitivity | Storage Location |
| --- | --- | --- |
| Supabase Service Role Key & DB credentials | Critical | Server environment variables only (`SUPABASE_SERVICE_ROLE_KEY`) |
| User access & refresh tokens | Critical | `HttpOnly` / `SameSite=Lax` cookies (`rd_at`, `rd_rt`); short-lived memory for Realtime |
| Student submission files (`.pdf`, `.zip`) | High | Private Supabase Storage bucket `lab-submissions` (`student_id/assignment_id/vN-...`) |
| Reviewer private drafts (`review_drafts`) & similarity reports (`similarity_reports`) | High | Supabase PostgreSQL (reviewer-only RLS policies) |
| Published feedback, grades, receipts (`review_decisions`, `submission_versions`) | High | Supabase PostgreSQL (immutable versions, course-scoped RLS) |
| Security audit trail (`security_audit_logs`) & rate-limit state (`rate_limit_buckets`) | Medium–High | Supabase PostgreSQL (`service_role` access only; append-only trigger) |

## 2. Entry Points & Trust Boundaries

1. **Browser -> CDN / Static PWA (`index.html`, `dist/`, `sw.js`)**
   - *Boundary*: Untrusted client environment vs. trusted application bundle.
   - *Controls*: No secrets in Vite `VITE_*` variables except public URL and publishable key; strict `NetworkOnly` Workbox rules for `/api/*`, `*.supabase.co`, `/storage/v1/`, `/auth/v1/`, `/rest/v1/`, and signed `?token=` URLs; cache purge of runtime/storage caches on logout.
2. **Browser -> Express BFF / Vercel Serverless (`/api/*`)**
   - *Boundary*: External HTTP clients vs. authenticated Express handlers.
   - *Controls*: Correlation IDs (`X-Request-Id`), strict origin allowlist CORS, CSRF protection via custom header `X-ReviewDesk-Client: 1` for cookie-authenticated mutations, request body caps (512 KB JSON, 15.5 MB upload), UUID validation, PostgreSQL distributed rate limiting, and user-scoped Supabase clients (`createRequestScopedSupabaseClient`) rather than bypassing RLS with `service_role`.
3. **Browser -> WebSocket Server (`/ws`, non-serverless mode)**
   - *Boundary*: Upgrade handshake & room join messages vs. live collaborative reviewer drafts.
   - *Controls*: `Origin` allowlist check on HTTP `upgrade` handshake, `maxPayload: 64 * 1024`, server-side user lookup & `reviewer` role check on `room:join` (stopping CSWSH and spoofing).
4. **Express Server -> Supabase PostgreSQL & Storage**
   - *Boundary*: Server API logic vs. database triggers, RLS policies, and storage bucket.
   - *Controls*: Parameterized Supabase queries, `SECURITY DEFINER` RPCs pinned to fixed `search_path`, ownership checks (`is_course_member`, `is_reviewer_for_assignment`, `is_reviewer_for_submission_version`), and immutable audit triggers.

## 3. STRIDE Analysis

| Category | Threat Scenario | Mitigation Implemented |
| --- | --- | --- |
| **Spoofing** | Brute-force password guessing or forged demo identity in production | BFF `/api/auth/login` with distributed `auth_login_failed` (5 / 15 min) + `auth_login_ip` (25 / 15 min); demo mode headers ignored unless `isPublicDemoEnabled()` and isolated from Supabase data; server ignores client-supplied user IDs on `/api/*`. |
| **Tampering** | Student overwriting historical submission versions, grades, or timestamps; Zip-Slip upload paths | Trigger `prevent_submission_version_mutation()` blocks `UPDATE`/`DELETE` on `submission_versions`; `finalize_submission_version()` allocates atomic sequence numbers with idempotency keys; `inspectAndExtractZip()` blocks `..`, leading slashes, backslashes, null bytes, and >200 entries / >20 MB uncompressed. |
| **Repudiation** | Disputed submission timing or unrecorded admin/auth failures | Server timestamps recorded in UTC with deterministic `RD-XXXXXXXX-VN` receipts; `security_audit_logs` records auth failures, rate limits, CORS/CSRF rejections, review decisions, and storage denials with correlation IDs and irreversible append-only triggers. |
| **Information Disclosure** | Cross-student submission/file reads (IDOR/BOLA), private draft leakage, secret leaks in bundles/CSVs | RLS isolates students to their own `submissions`, `submission_versions`, and published `review_decisions`; `review_drafts` and `similarity_reports` restricted strictly to course reviewers; signed storage URLs expire in 180s; CSV export neutralizes spreadsheet formula injection (`csvExport.ts`); source maps disabled (`sourcemap: false`). |
| **Denial of Service** | ZIP bombs, oversized uploads, credential stuffing, storage exhaustion | Strict `MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES` (2 MB) & `MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES` (20 MB), 15 MB upload size limit, 100 MB per-student storage quota (`MAX_STUDENT_STORAGE_BYTES`), distributed rate limits with fail-closed behavior on sensitive writes/auth. |
| **Elevation of Privilege** | Student calling reviewer routes, self-promoting via RPC, or modifying course memberships | Route-level `actor.role === 'reviewer'` + course membership checks on `/api/reviewer/*` and `/api/versions/*`; `006_schema_grants.sql` revokes `admin_provision_course_member` from `public`, `anon`, and `authenticated` (`service_role` only); `POST /api/auth/register` returns `403`. |
