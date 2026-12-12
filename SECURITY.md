# Security Policy

## Supported Versions

Review Desk (`main` branch) is actively maintained and hardened for deployment on Vercel with Supabase PostgreSQL, Supabase Auth, and private Supabase Storage.

## Reporting a Vulnerability

If you discover a security issue in Review Desk, please report it responsibly without posting secrets, credentials, or private student records in public issues:

1. Contact the repository owner (**Soma Roy**, GitHub `@somaroyy97-spec`) via private repository security advisory or direct contact.
2. Include the affected route, component, reproduction steps, and observed impact.
3. Do not probe live user data or share test credentials or environment secrets in reports.

## Security Architecture Highlights

- **Backend-for-Frontend (BFF) Authentication**: Production sign-in, session refresh, password reset, and logout run through server endpoints (`/api/auth/*`) issuing `HttpOnly`, `SameSite=Lax`, `Secure` (on HTTPS) cookies (`rd_at`, `rd_rt`), keeping JWTs and refresh tokens out of `localStorage`.
- **Least-Privilege Database & Storage Isolation**: Supabase Row Level Security (RLS) is enabled on every application table, paired with explicit role grants in `006_schema_grants.sql` and private object storage policies on the `lab-submissions` bucket.
- **Distributed Atomic Rate Limiting**: Production brute-force, submission, upload, read/write, and search throttling is enforced atomically in PostgreSQL via `public.check_rate_limit` (`009_security_audit_and_rate_limits.sql`) with standard `X-RateLimit-*` and `Retry-After` headers.
- **Strict File Handling & Immutable Revisions**: Uploaded PDF and ZIP coursework files undergo extension allowlisting, magic-byte inspection, Zip-Slip path traversal blocking, decompressed entry/size caps, per-student storage quotas (100 MB), and transactional monotonic versioning (`public.finalize_submission_version`).
- **Demo Sandbox Isolation**: The fictional **Explore demo** sandbox never exposes real Supabase records and can be strictly disabled in production via `DISABLE_PUBLIC_DEMO="true"`. Authentication never silently falls back to demo mode on failure.
