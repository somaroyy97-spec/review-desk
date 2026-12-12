# Deployment & Pipeline Security — Review Desk

## Vercel Production Architecture

- **Framework & Output**: Vite static build (`dist/` with `build.sourcemap: false`) paired with Express Serverless entrypoint (`api/index.ts`) routed by [vercel.json](file:///c:/Users/chakr/Downloads/review-desk/vercel.json).
- **WebSockets in Serverless**: Vercel Functions do not host persistent WebSocket servers; `/api/config` advertises `wsEnabled: false` when `process.env.VERCEL` is set, falling back cleanly to Supabase Realtime / polling without spurious `/ws` connection errors.
- **CDN & Runtime Headers (`vercel.json` + `src/server/security.ts`)**:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY` (overridden to `SAMEORIGIN` strictly for verified inline PDF previews)
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cache-Control: private, no-store, max-age=0` on all `/api/*` responses
  - Strict `Content-Security-Policy` on Express routes (`script-src 'self'` in production, `object-src`/`frame-src` restricted to `'self'`, `blob:`, and configured Supabase origin, `frame-ancestors 'none'`).

## Environment Variable Isolation

| Variable | Exposure | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Public client bundle | Supabase project URL for Realtime/auth callback |
| `VITE_SUPABASE_ANON_KEY` | Public client bundle | Supabase publishable anon key (safe with RLS enforced) |
| `SUPABASE_URL` | Server-only | Backend Supabase API requests |
| `SUPABASE_ANON_KEY` | Server-only | User-scoped Supabase client requests (`Authorization` / BFF cookies) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only (Production secret) | Admin provisioning, similarity storage reads, distributed rate limits & audit logs |
| `SIGNED_URL_SECRET` | Server-only (optional) | Cross-instance HMAC key for demo/ephemeral file tokens |
| `APP_URL` | Server config | Production origin allowlist (`https://review-desk-neon.vercel.app`) |
| `DISABLE_PUBLIC_DEMO` | Server config (`"true"` optional) | Disables unauthenticated "Explore demo" sandbox endpoints in strict deployments |
| `DEFAULT_TIMEZONE` | Server/app display config | Course display timezone (`Asia/Kolkata`) |

> **Preview Environment Guidance**: Isolate Supabase projects between preview/staging and production whenever feasible; never grant `SUPABASE_SERVICE_ROLE_KEY` to untrusted fork builds.

## Continuous Integration & GitHub Controls

- **CI Pipeline ([.github/workflows/security-ci.yml](file:///c:/Users/chakr/Downloads/review-desk/.github/workflows/security-ci.yml))**: Runs with `contents: read` minimal permissions and executes `npm ci`, `npm run lint` (`tsc --noEmit`), `npm test` (unit + security tests), `npm audit --audit-level=high`, `npm run build`, and regex secret inspection across source files and `dist/`.
- **Dependency Updates ([.github/dependabot.yml](file:///c:/Users/chakr/Downloads/review-desk/.github/dependabot.yml))**: Weekly automated npm security/version PR checks.
- **Recommended GitHub Repository Settings (Account-Owner Console)**:
  - Enable GitHub Secret Scanning & Push Protection on `somaroyy97-spec/review-desk` (or upgrade plan if private-repo push protection requires Team/GHAS).
  - Protect `main` branch requiring `security-checks` workflow status before merge and disallowing force pushes.
  - Enable Vercel Deployment Protection for non-production preview URLs in Vercel Dashboard -> Project Settings -> Deployment Protection.
