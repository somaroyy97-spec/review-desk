-- Review Desk — Reproducible Seed Script
-- Run after creating 1 reviewer and 2 test students in Supabase Auth (or via supabase/provision-seed.ts):
--   Reviewer: ananya.mehta@reviewdesk.edu
--   Student 1: aarav.sharma@student.edu
--   Student 2: diya.sen@student.edu

insert into public.courses (code, title, term, timezone)
values (
  'CS-304',
  'Modern Web Development',
  'Autumn 2026',
  'Asia/Kolkata'
)
on conflict (code) do nothing;

-- Seed Web Development assignments in UTC (displayed in Asia/Kolkata IST)
insert into public.assignments (
  course_id, title, instructions, accepted_types, max_file_size_bytes, deadline_at, timezone, late_policy
)
select
  c.id,
  a.title,
  a.instructions,
  a.accepted_types,
  a.max_file_size_bytes,
  a.deadline_at,
  'Asia/Kolkata',
  a.late_policy
from public.courses c
cross join (
  values
    (
      'Lab 04: Responsive Portfolio & REST Client',
      'Build a responsive portfolio page with semantic landmarks, accessible keyboard navigation, and a live REST client panel that handles loading, empty, and retry states. Export either an architecture report PDF with screenshots or a zipped project bundle containing source files and README.',
      array['pdf', 'zip']::text[],
      15728640::bigint,
      '2026-12-18T18:29:00Z'::timestamptz,
      'allow_late'
    ),
    (
      'Lab 05: Accessible Form Engine & State Persistence',
      'Implement a multi-step coursework intake form with explicit field labels, inline aria-live validation, keyboard focus restoration, and persistent local draft recovery. Submit a PDF test dossier or a ZIP archive containing your TypeScript source and test suite.',
      array['pdf', 'zip']::text[],
      20971520::bigint,
      '2026-12-22T18:29:00Z'::timestamptz,
      'allow_late'
    ),
    (
      'Lab 06: Express API & Auth Middleware',
      'Design a REST API with request-scoped authorization, strict payload validation, rate limiting, and structured error envelopes. Submit your zipped codebase or signed architecture walkthrough PDF before the strict cutoff.',
      array['pdf', 'zip']::text[],
      26214400::bigint,
      '2026-12-28T18:29:00Z'::timestamptz,
      'block_late'
    )
) as a(title, instructions, accepted_types, max_file_size_bytes, deadline_at, late_policy)
where c.code = 'CS-304'
  and not exists (
    select 1 from public.assignments existing
    where existing.course_id = c.id and existing.title = a.title
  );
