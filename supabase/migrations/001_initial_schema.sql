-- Review Desk — 001 Initial Relational Schema
-- Stores UTC timestamps; application formats explicitly in course timezone (default Asia/Kolkata).

create extension if not exists "pgcrypto";

-- 1. User Profiles (linked 1:1 to auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text not null,
  avatar_initials text not null default 'RD',
  global_role text not null default 'student' check (global_role in ('student', 'reviewer', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Courses
create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  title text not null,
  term text not null,
  timezone text not null default 'Asia/Kolkata',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 3. Course Memberships (controls access to assignments, submissions, reviews, and private files)
create table if not exists public.course_memberships (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('student', 'reviewer')),
  created_at timestamptz not null default now(),
  unique (course_id, user_id)
);

create index if not exists idx_course_memberships_user on public.course_memberships(user_id);
create index if not exists idx_course_memberships_course_role on public.course_memberships(course_id, role);

-- 4. Assignments
create table if not exists public.assignments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null,
  instructions text not null,
  accepted_types text[] not null default array['pdf', 'zip'],
  max_file_size_bytes bigint not null default 15728640 check (max_file_size_bytes > 0 and max_file_size_bytes <= 104857600),
  deadline_at timestamptz not null,
  timezone text not null default 'Asia/Kolkata',
  late_policy text not null default 'allow_late' check (late_policy in ('allow_late', 'block_late')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_assignments_course on public.assignments(course_id);

-- 5. Submissions (one logical thread per student per assignment)
create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  latest_version_number integer not null default 0 check (latest_version_number >= 0),
  status text not null default 'not_submitted' check (status in ('not_submitted', 'submitted', 'revision_requested', 'reviewed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (assignment_id, student_id)
);

create index if not exists idx_submissions_assignment on public.submissions(assignment_id);
create index if not exists idx_submissions_student on public.submissions(student_id);

-- 6. Immutable Submission Versions (never updated or deleted once finalized)
create table if not exists public.submission_versions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions(id) on delete cascade,
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  idempotency_key text not null,
  original_filename text not null,
  mime_type text not null,
  file_ext text not null check (file_ext in ('pdf', 'zip')),
  file_size_bytes bigint not null check (file_size_bytes > 0),
  storage_path text not null unique,
  sha256_checksum text not null,
  submitted_at timestamptz not null default now(),
  is_late boolean not null default false,
  receipt_code text not null unique,
  unique (submission_id, version_number),
  unique (submission_id, idempotency_key)
);

create index if not exists idx_submission_versions_submission on public.submission_versions(submission_id, version_number desc);

-- Immutability guard: prevent modification of finalized version metadata
create or replace function public.prevent_submission_version_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'submission_versions rows are immutable once created';
end;
$$;

drop trigger if exists trg_submission_versions_immutable on public.submission_versions;
create trigger trg_submission_versions_immutable
before update or delete on public.submission_versions
for each row execute function public.prevent_submission_version_mutation();

-- 7. Published Review Decisions (scoped to a specific submission_version)
create table if not exists public.review_decisions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions(id) on delete cascade,
  submission_version_id uuid not null references public.submission_versions(id) on delete cascade,
  reviewer_id uuid not null references public.profiles(id) on delete restrict,
  decision text not null check (decision in ('reviewed', 'revision_requested')),
  feedback text not null,
  published_at timestamptz not null default now(),
  constraint feedback_required_for_revision check (
    decision <> 'revision_requested' or length(trim(feedback)) >= 10
  )
);

create index if not exists idx_review_decisions_version on public.review_decisions(submission_version_id);
create index if not exists idx_review_decisions_submission on public.review_decisions(submission_id, published_at desc);

-- 8. Private Reviewer Drafts (scoped to reviewer + submission_version; supports Realtime collaborative sync)
create table if not exists public.review_drafts (
  id uuid primary key default gen_random_uuid(),
  submission_version_id uuid not null references public.submission_versions(id) on delete cascade,
  reviewer_id uuid not null references public.profiles(id) on delete cascade,
  draft_text text not null default '',
  last_editor_name text not null default '',
  updated_at timestamptz not null default now(),
  unique (submission_version_id, reviewer_id)
);

create index if not exists idx_review_drafts_version on public.review_drafts(submission_version_id);

-- 9. Automated Similarity Reports (background job results visible only to authorized reviewers)
create table if not exists public.similarity_reports (
  id uuid primary key default gen_random_uuid(),
  submission_version_id uuid not null unique references public.submission_versions(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'failed')),
  overall_score_percent numeric(5,2) not null default 0 check (overall_score_percent >= 0 and overall_score_percent <= 100),
  peer_score_percent numeric(5,2) not null default 0,
  public_repo_score_percent numeric(5,2) not null default 0,
  matched_sources jsonb not null default '[]'::jsonb,
  files_analyzed integer not null default 0,
  started_at timestamptz,
  completed_at timestamptz,
  error_message text
);

create index if not exists idx_similarity_reports_version on public.similarity_reports(submission_version_id);

-- 10. Atomic & Idempotent Version Allocation RPC
create or replace function public.finalize_submission_version(
  p_assignment_id uuid,
  p_student_id uuid,
  p_idempotency_key text,
  p_original_filename text,
  p_mime_type text,
  p_file_ext text,
  p_file_size_bytes bigint,
  p_storage_path text,
  p_sha256_checksum text
)
returns public.submission_versions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_assignment public.assignments;
  v_submission public.submissions;
  v_existing public.submission_versions;
  v_next_version integer;
  v_now timestamptz := now();
  v_is_late boolean;
  v_receipt text;
  v_created public.submission_versions;
begin
  select * into v_assignment from public.assignments where id = p_assignment_id;
  if not found then
    raise exception 'Assignment not found';
  end if;

  if not (p_file_ext = any(v_assignment.accepted_types)) then
    raise exception 'File type .% is not accepted for this assignment', p_file_ext;
  end if;

  if p_file_size_bytes <= 0 or p_file_size_bytes > v_assignment.max_file_size_bytes then
    raise exception 'File size exceeds allowed limit of % bytes', v_assignment.max_file_size_bytes;
  end if;

  v_is_late := v_now > v_assignment.deadline_at;
  if v_is_late and v_assignment.late_policy = 'block_late' then
    raise exception 'Deadline has passed and late submissions are closed';
  end if;

  -- Upsert & lock logical submission row to serialize concurrent uploads
  insert into public.submissions (assignment_id, student_id, latest_version_number, status)
  values (p_assignment_id, p_student_id, 0, 'not_submitted')
  on conflict (assignment_id, student_id) do nothing;

  select * into v_submission
  from public.submissions
  where assignment_id = p_assignment_id and student_id = p_student_id
  for update;

  -- Idempotency check: return existing confirmed version if key already processed
  select * into v_existing
  from public.submission_versions
  where submission_id = v_submission.id and idempotency_key = p_idempotency_key;

  if found then
    return v_existing;
  end if;

  v_next_version := v_submission.latest_version_number + 1;
  v_receipt := 'RD-' || upper(substr(encode(gen_random_bytes(4), 'hex'), 1, 8)) || '-V' || v_next_version;

  insert into public.submission_versions (
    submission_id, assignment_id, student_id, version_number,
    idempotency_key, original_filename, mime_type, file_ext,
    file_size_bytes, storage_path, sha256_checksum,
    submitted_at, is_late, receipt_code
  )
  values (
    v_submission.id, p_assignment_id, p_student_id, v_next_version,
    p_idempotency_key, p_original_filename, p_mime_type, p_file_ext,
    p_file_size_bytes, p_storage_path, p_sha256_checksum,
    v_now, v_is_late, v_receipt
  )
  returning * into v_created;

  update public.submissions
  set latest_version_number = v_next_version,
      status = 'submitted',
      updated_at = v_now
  where id = v_submission.id;

  insert into public.similarity_reports (submission_version_id, status)
  values (v_created.id, 'pending')
  on conflict (submission_version_id) do nothing;

  return v_created;
end;
$$;
