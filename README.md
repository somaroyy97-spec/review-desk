# Review Desk

**Built by Soma Roy** — A calm, mobile-ready coursework submission and feedback portal with immutable versioned receipts, automated similarity verification, and collaborative live review.

**Live App:** [https://review-desk-neon.vercel.app](https://review-desk-neon.vercel.app)

## Visual Preview

![Review Desk mint-and-white desktop landing page showing the embedded Lab 04 assignment workspace preview](docs/images/landing-desktop.png)

![Review Desk desktop reviewer workspace displaying Aarav Sharma's v1 PDF submission preview, version history, and published revision feedback](docs/images/reviewer-workspace.png)

![Review Desk 390 px mobile student view displaying capsule navigation, server-confirmed Version 2 receipt, and immutable submission history](docs/images/mobile-student-receipt.png)

---

## What Review Desk Solves

University lab courses often scatter coursework PDFs, ZIP code bundles, revision requests, and grading notes across messaging threads, email attachments, and shared folders — leaving students uncertain whether an upload went through and leaving reviewers without clean side-by-side revision context. Review Desk replaces that friction with one structured revision workspace: every student upload generates a server-confirmed `RD-XXXXXXXX-VN` receipt tied to an immutable archive version, and every reviewer decision stays paired with the exact version reviewed.

## Use Cases

- **Students**: Inspect assignment deadlines and late policies, submit `.pdf` or `.zip` lab bundles with server-verified receipts, read inline revision requests, upload Version 2+ revisions without overwriting older attempts, and download historical artifacts on desktop or mobile (including offline shell recovery).
- **Reviewers / Teaching Staff**: Triage submissions from a filterable Review Queue, preview PDFs or inspect source files inside ZIP bundles, review token-normalized similarity scores (`cosine` overlap against peers and reference snippets), co-draft private notes, publish revision requests or grades, and export spreadsheet-safe CSV reports.

## Implemented Features

- **Immutable Versioned Submissions & Receipts**: Atomic PostgreSQL sequencing (`finalize_submission_version`), SHA-256 artifact hashes, server UTC timestamps rendered explicitly in course timezone (`Asia/Kolkata` / IST), and idempotency keys preventing duplicate submissions on retry.
- **Reviewer Queue, CSV Reports & Live Co-Drafting**: Filterable course queue, RFC 4180 CSV export with formula-injection neutralization, private reviewer drafts (`review_drafts`), and real-time collaborative presence (WebSocket locally, Supabase Realtime in production).
- **Similarity & Archive Inspection**: Deterministic comment/whitespace-normalized code extraction across ZIP bundles, Zip-Slip path traversal blocking, and ZIP bomb size/entry caps (`MAX_ZIP_ENTRIES = 200`, `20 MB` total uncompressed limit).
- **Hardened Authentication & Row-Level Security**: Backend-for-Frontend (`HttpOnly`, `SameSite=Lax`, `Secure`) cookie auth (`/api/auth/*`), distributed atomic PostgreSQL rate limiting (`public.check_rate_limit`), private Supabase Storage (`lab-submissions`), and short-lived signed download URLs.
- **PWA & Capsule Navigation**: Responsive 390 px mobile capsule navigation, installable PWA manifest and icons, strict `NetworkOnly` service-worker rules preventing caching of API responses or signed storage URLs, and offline fallback page.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Radix UI, Lucide Icons, Motion, `vite-plugin-pwa` (Workbox)
- **Backend & Real-Time**: Express (Node.js & Vercel Serverless `/api/index`), `ws` (local collaborative rooms), `fflate`
- **Database, Auth & Storage**: Supabase Auth, Supabase PostgreSQL with Row Level Security (RLS), Supabase Realtime, Supabase Private Object Storage
- **Security & Testing**: Node built-in test runner via `tsx --test` (`26` automated tests), distributed PostgreSQL rate limiter, immutable `security_audit_logs`, GitHub Actions security CI

## Demo Mode vs. Live Supabase Mode

- **Explore Demo (Public Sandbox)**: Clicking **Explore demo** on the landing page launches a self-contained in-memory workspace populated with fictional CS-304 coursework records so first-time visitors and reviewers can test switching between student (`Aarav Sharma`, `Diya Sen`) and reviewer (`Prof. Ananya Mehta`, `Dr. Kabir Rao`) views without an account. Demo state stays completely isolated from live Supabase tables and can be disabled strictly in production by setting `DISABLE_PUBLIC_DEMO="true"`.
- **Live Supabase Mode**: Signing in with **Sign in with Supabase** authenticates real user accounts through `/api/auth/login` (`HttpOnly` cookies + Supabase Auth), enforces PostgreSQL RLS policies and distributed rate limits, and stores uploaded lab files in the private `lab-submissions` bucket.

## Local Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment (Optional for Demo, Required for Live Mode)

Copy `.env.example` to `.env` to connect your Supabase backend (leave Supabase variables unset to launch directly in Demo mode):

```bash
cp .env.example .env
```

Required variables for live Supabase mode:

- `VITE_SUPABASE_URL` & `SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY` & `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server-side only — never prefix with `VITE_`)
- `APP_URL` (e.g., `http://localhost:3000` locally or production origin on Vercel)
- `DEFAULT_TIMEZONE` (`Asia/Kolkata`)

### 3. Run Locally & Verify

```bash
npm run dev       # Starts Express API + Vite dev server + WebSocket rooms on port 3000
npm run lint      # TypeScript type-check (tsc --noEmit)
npm test          # Runs 26 unit and security regression tests
npm run build     # Builds production PWA assets into dist/
```

## Supabase Setup

1. Create a Supabase project and execute the SQL migrations in order (`supabase/migrations/`):
   - `001_initial_schema.sql` through `009_security_audit_and_rate_limits.sql`
   - Optionally load sample course metadata from `supabase/seed.sql`.
2. Ensure Storage bucket `lab-submissions` exists and remains **private** (`Public bucket: off`).
3. Under **Authentication -> Providers -> Email**, keep Email sign-in enabled.
4. Under **Authentication -> URL Configuration**, set **Site URL** to your production domain (e.g., `https://review-desk-neon.vercel.app`) and allow `/auth/callback` redirect URLs (`http://localhost:3000/**` and `https://<your-domain>/auth/callback`).
5. Provision users and roles safely server-side using `scripts/provision-supabase-users.ts` or `service_role` calls to `public.admin_provision_course_member`.

## Security Documentation

Full threat modeling, RLS matrices, distributed rate-limit policies, API controls, and audit evidence are documented directly in the repository:

- [Security Policy](SECURITY.md)
- [Security Audit Report](SECURITY_AUDIT_REPORT.md)
- [Threat Model](THREAT_MODEL.md)
- [API Security Reference](API_SECURITY.md)
- [Rate Limit Policy](RATE_LIMIT_POLICY.md)
- [RLS Policy & Privilege Matrix](RLS_POLICY_MATRIX.md)
- [Deployment & Pipeline Security](DEPLOYMENT_SECURITY.md)
- [Security Test Results](SECURITY_TEST_RESULTS.md)

## Vercel Deployment

The repository ships with [vercel.json](vercel.json) and [api/index.ts](api/index.ts) preconfigured for zero-config Express + Vite deployment:

1. Connect the repository in Vercel (`Build Command: npm run build`, `Output Directory: dist`).
2. Add the environment variables from `.env.example` under **Project Settings -> Environment Variables** (`SUPABASE_SERVICE_ROLE_KEY` scoped as sensitive server-side secret).
3. Deploy to Production and verify `Site URL` and Redirect URLs in Supabase match the assigned `https://` production URL.
