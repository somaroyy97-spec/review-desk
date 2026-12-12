# Review Desk

A lab submission and feedback portal built by **Soma Roy** featuring versioned coursework uploads (PDF & ZIP), immutable receipts, automated similarity checking, and real-time collaborative reviewing.

## Architecture

- **Frontend**: React 19, TypeScript (strict), Tailwind CSS v4, Radix/shadcn accessible primitives, locally bundled Inter & JetBrains Mono fonts, PWA via `vite-plugin-pwa`.
- **Backend**: Express 4 + WebSocket (`ws`) server (`server.ts`) mounting Vite middleware in development and serving the production build from `dist/`.
- **Data & Auth**:
  - **Explore demo (default without env vars)**: Isolated sandbox with 1 course (`CS-304 · Modern Web Development`, `Asia/Kolkata`), 2 students (`Aarav Sharma`, `Diya Sen`), 2 reviewers (`Prof. Ananya Mehta`, `Dr. Kabir Rao`), real PDF/ZIP uploads, background similarity checks, and WebSocket live collaboration.
  - **Supabase (production)**: Request-scoped Supabase clients authenticated with caller JWTs so PostgreSQL Row-Level Security (RLS) and private `lab-submissions` Storage policies enforce every read, write, and signed URL. Live presence and draft syncing run over Supabase Realtime channels.

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment template:
   ```bash
   cp .env.example .env
   ```
   Leave Supabase values unset to run in the isolated **Explore demo** sandbox, or fill in your Supabase project keys to enable real authentication and persistence.
3. Generate PWA PNG & ICO icon assets (already pre-generated in `public/`):
   ```bash
   npm run generate-icons
   ```
4. Start the development server on port `3000`:
   ```bash
   npm run dev
   ```

## Supabase Migrations & Role Provisioning

Run the SQL migrations in order via the Supabase SQL Editor or Supabase CLI (`supabase db push`):

1. `supabase/migrations/001_initial_schema.sql` — Tables (`profiles`, `courses`, `course_memberships`, `assignments`, `submissions`, `submission_versions` with immutability trigger, `review_decisions`, `review_drafts`, `similarity_reports`) and atomic idempotent `finalize_submission_version` RPC.
2. `supabase/migrations/002_rls_and_storage.sql` — Enables RLS on every table, creates private `lab-submissions` storage bucket with matching folder policies, and enables Realtime publication on `review_drafts` and `similarity_reports`.
3. `supabase/migrations/003_admin_role_provisioning.sql` — Service-role-only `admin_provision_course_member` function (revoked from `public`, `anon`, and `authenticated`).
4. `supabase/seed.sql` — Seeds `CS-304 · Modern Web Development` and initial assignments.

### Provisioning 1 Reviewer & 2 Test Students (Trusted Admin Path)

Real reviewer roles can only be provisioned through the administrative service-role path:

```bash
SUPABASE_URL="https://<project>.supabase.co" \
SUPABASE_SERVICE_ROLE_KEY="<service-role-key>" \
SEED_USER_PASSWORD="<strong-test-password>" \
npx tsx scripts/provision-supabase-users.ts
```

## Testing & Verification

- **Unit tests** (similarity engine, file/magic-byte validation, deadlines, idempotency, stale-review guards, access isolation):
  ```bash
  npm test
  ```
- **Type checking**:
  ```bash
  npm run lint
  ```
- **Production build**:
  ```bash
  npm run build
  ```

## Deployment (Vercel / Node)

1. Push the repository and connect it to Vercel (or any Node 20+ host such as Cloud Run).
2. Configure environment variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_URL`).
3. Build command: `npm run build`
4. Start command: `npm start` (runs `tsx server.ts` serving `dist/`, `/api/*`, and `/ws/review`).

---

*Made with love By soma roy*
