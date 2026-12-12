# Review Desk

A lab submission and feedback portal built by **Soma Roy** featuring versioned coursework uploads (PDF & ZIP), immutable receipts, automated similarity checking, and real-time collaborative reviewing.

**Live Production URL:** https://review-desk-neon.vercel.app

## Architecture

- **Frontend**: React 19, TypeScript (strict), Tailwind CSS v4, Radix accessible primitives, locally bundled Inter & JetBrains Mono fonts, PWA via `vite-plugin-pwa`.
- **Backend**: Express 4 + WebSocket (`ws`) server (`server.ts` / `src/server/app.ts`) mounting Vite middleware in local development and deployed to Vercel via `api/index.ts` and `vercel.json` (static Vite SPA in `dist/` + Express serverless API on `/api/*`).
- **Offline & Cache Safety**: Workbox precaches only the public application shell, icons, fonts, and `offline.html`. All `/api/*` routes, `*.supabase.co` endpoints, `/storage/v1/`, `/auth/v1/`, `/rest/v1/`, and signed URLs (`?token=`, `?signature=`) are forced to `NetworkOnly` with `Cache-Control: private, no-store, max-age=0`.

## Demo Mode vs. Live Mode

Review Desk supports two cleanly separated modes:

- **Explore demo (sandbox)**: Available directly from the landing page without signing in. Uses an isolated in-memory/temp-disk `DemoStore` with sample course `CS-304 · Modern Web Development` (`Asia/Kolkata`), sample personas (`Aarav Sharma`, `Diya Sen`, `Prof. Ananya Mehta`, `Dr. Kabir Rao`), real PDF/ZIP uploads, similarity checks, and local WebSocket co-drafting. Demo data never touches real Supabase accounts or storage.
- **Live mode (Supabase)**: When Supabase environment variables are configured, **Sign in** authenticates real accounts via Supabase Auth (`signInWithPassword` and URL callbacks). Every API request constructs a request-scoped Supabase client with the caller's JWT so PostgreSQL Row-Level Security (RLS) and private `lab-submissions` Storage policies enforce all reads, writes, and short-lived signed URLs. Live reviewer presence and draft syncing run over Supabase Realtime channels.

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy the environment template and fill in your Supabase project values (leave unset to run in Demo sandbox mode):
   ```bash
   cp .env.example .env
   ```
   Required variables:
   - `VITE_SUPABASE_URL` / `SUPABASE_URL` — Supabase project URL
   - `VITE_SUPABASE_ANON_KEY` / `SUPABASE_ANON_KEY` — Supabase publishable/anon key
   - `SUPABASE_SERVICE_ROLE_KEY` — Server-side privileged key (never expose to browsers or commit to Git)
   - `APP_URL` — Application origin (`http://localhost:3000` locally, or your production URL)
   - `DEFAULT_TIMEZONE` — `Asia/Kolkata`
3. Start the development server on port `3000`:
   ```bash
   npm run dev
   ```

## Supabase Setup & Migrations

Run the version-controlled SQL migrations in order via the Supabase SQL Editor or Supabase CLI:

1. `supabase/migrations/001_initial_schema.sql` — Tables (`profiles`, `courses`, `course_memberships`, `assignments`, `submissions`, `submission_versions` with immutability trigger, `review_decisions`, `review_drafts`, `similarity_reports`) and `finalize_submission_version` RPC.
2. `supabase/migrations/002_rls_and_storage.sql` — Enables RLS on all tables, creates the private `lab-submissions` storage bucket with folder policies, and enables Realtime on `review_drafts` and `similarity_reports`.
3. `supabase/migrations/003_admin_role_provisioning.sql` — Service-role-only `admin_provision_course_member` function (revoked from `public`, `anon`, and `authenticated`).
4. `supabase/migrations/004_review_grades.sql` — Optional `grade` column on `review_decisions`.
5. `supabase/migrations/005_rls_and_rpc_fixes.sql` — Reviewer `UPDATE` policy on `submissions`, `DELETE` policy on `review_drafts`, and `finalize_submission_version` caller/course membership guards.
6. `supabase/migrations/006_schema_grants.sql` — Least-privilege schema and table grants for `authenticated` and `service_role`.
7. `supabase/migrations/007_fix_receipt_gen.sql` — Schema-independent receipt generation in `finalize_submission_version`.
8. `supabase/migrations/008_reviewer_profile_visibility.sql` — Security-definer helper allowing enrolled students to read assigned course reviewer display names on published decisions.
9. `supabase/seed.sql` — Seeds `CS-304 · Modern Web Development` and initial assignments.

### Auth URL Configuration

In **Supabase Dashboard -> Authentication -> URL Configuration**, set:
- **Site URL**: `https://review-desk-neon.vercel.app`
- **Redirect URLs**:
  - `https://review-desk-neon.vercel.app`
  - `https://review-desk-neon.vercel.app/**`
  - `https://review-desk-neon.vercel.app/auth/callback`
  - `http://localhost:3000/**`

### Provisioning Test Reviewer & Students (Trusted Admin Path)

Real reviewer roles are provisioned only via the server-side service role:

```bash
SUPABASE_URL="https://<project-ref>.supabase.co" \
SUPABASE_SERVICE_ROLE_KEY="<service-role-key>" \
SEED_USER_PASSWORD="<strong-test-password>" \
npx tsx scripts/provision-supabase-users.ts
```

## Verification & Checks

- **Type check**:
  ```bash
  npm run lint
  ```
- **Unit tests**:
  ```bash
  npm test
  ```
- **Production build**:
  ```bash
  npm run build
  ```

## Deployment (Vercel)

1. Connect the repository to Vercel (`vercel.json` builds `dist/` via `npm run build` and routes `/api/*` to `api/index.ts`).
2. Configure environment variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_URL`, `DEFAULT_TIMEZONE`).
3. For standalone Node hosting, run `npm run build` followed by `npm start` (`tsx server.ts`).

---

*Made with love By soma roy*
