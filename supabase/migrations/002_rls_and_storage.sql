-- Review Desk — 002 Row-Level Security (RLS), Private Storage Policies, and Realtime Publication

-- Helper predicates (evaluated with caller's auth.uid())
create or replace function public.is_course_member(p_course_id uuid, p_role text default null)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.course_memberships cm
    where cm.course_id = p_course_id
      and cm.user_id = auth.uid()
      and (p_role is null or cm.role = p_role)
  );
$$;

create or replace function public.is_reviewer_for_assignment(p_assignment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.assignments a
    join public.course_memberships cm on cm.course_id = a.course_id
    where a.id = p_assignment_id
      and cm.user_id = auth.uid()
      and cm.role = 'reviewer'
  );
$$;

create or replace function public.is_reviewer_for_submission_version(p_version_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.submission_versions sv
    join public.assignments a on a.id = sv.assignment_id
    join public.course_memberships cm on cm.course_id = a.course_id
    where sv.id = p_version_id
      and cm.user_id = auth.uid()
      and cm.role = 'reviewer'
  );
$$;

-- Enable RLS on EVERY application table
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.course_memberships enable row level security;
alter table public.assignments enable row level security;
alter table public.submissions enable row level security;
alter table public.submission_versions enable row level security;
alter table public.review_decisions enable row level security;
alter table public.review_drafts enable row level security;
alter table public.similarity_reports enable row level security;

-- 1. Profiles
create policy "profiles_select_self_or_course_reviewer"
on public.profiles for select
using (
  id = auth.uid()
  or exists (
    select 1
    from public.course_memberships cm_me
    join public.course_memberships cm_other on cm_me.course_id = cm_other.course_id
    where cm_me.user_id = auth.uid()
      and cm_me.role = 'reviewer'
      and cm_other.user_id = profiles.id
  )
);

create policy "profiles_update_self_name_only"
on public.profiles for update
using (id = auth.uid())
with check (id = auth.uid() and global_role = (select p.global_role from public.profiles p where p.id = auth.uid()));

-- 2. Courses
create policy "courses_select_members"
on public.courses for select
using (public.is_course_member(id, null));

-- 3. Course Memberships
create policy "memberships_select_self_or_course_reviewer"
on public.course_memberships for select
using (
  user_id = auth.uid()
  or public.is_course_member(course_id, 'reviewer')
);

-- 4. Assignments
create policy "assignments_select_enrolled"
on public.assignments for select
using (public.is_course_member(course_id, null));

create policy "assignments_insert_reviewer"
on public.assignments for insert
with check (public.is_course_member(course_id, 'reviewer'));

create policy "assignments_update_reviewer"
on public.assignments for update
using (public.is_course_member(course_id, 'reviewer'))
with check (public.is_course_member(course_id, 'reviewer'));

-- 5. Submissions
create policy "submissions_select_student_own_or_reviewer"
on public.submissions for select
using (
  student_id = auth.uid()
  or public.is_reviewer_for_assignment(assignment_id)
);

-- 6. Submission Versions (students see own only; reviewers see their assigned courses only)
create policy "versions_select_student_own_or_reviewer"
on public.submission_versions for select
using (
  student_id = auth.uid()
  or public.is_reviewer_for_assignment(assignment_id)
);

-- 7. Published Review Decisions
create policy "decisions_select_student_own_or_reviewer"
on public.review_decisions for select
using (
  exists (
    select 1 from public.submissions s
    where s.id = review_decisions.submission_id
      and (s.student_id = auth.uid() or public.is_reviewer_for_assignment(s.assignment_id))
  )
);

create policy "decisions_insert_reviewer"
on public.review_decisions for insert
with check (
  reviewer_id = auth.uid()
  and public.is_reviewer_for_submission_version(submission_version_id)
);

-- 8. Private Reviewer Drafts (never visible to students; scoped to reviewers on the assigned course)
create policy "drafts_select_reviewer_only"
on public.review_drafts for select
using (
  public.is_reviewer_for_submission_version(submission_version_id)
);

create policy "drafts_insert_reviewer_only"
on public.review_drafts for insert
with check (
  reviewer_id = auth.uid()
  and public.is_reviewer_for_submission_version(submission_version_id)
);

create policy "drafts_update_reviewer_only"
on public.review_drafts for update
using (
  public.is_reviewer_for_submission_version(submission_version_id)
)
with check (
  public.is_reviewer_for_submission_version(submission_version_id)
);

-- 9. Similarity Reports (visible strictly to authorized reviewers for that course)
create policy "similarity_select_reviewer_only"
on public.similarity_reports for select
using (
  public.is_reviewer_for_submission_version(submission_version_id)
);

-- 10. Private Storage Bucket & Object Policies
-- Storage object key convention: <course_id>/<assignment_id>/<student_id>/<version_uuid>/<filename>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'lab-submissions',
  'lab-submissions',
  false,
  52428800,
  array['application/pdf', 'application/zip', 'application/x-zip-compressed']
)
on conflict (id) do update
set public = false,
    file_size_limit = 52428800,
    allowed_mime_types = array['application/pdf', 'application/zip', 'application/x-zip-compressed'];

create policy "storage_students_upload_own_folder"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'lab-submissions'
  and (storage.foldername(name))[3] = auth.uid()::text
  and public.is_course_member(((storage.foldername(name))[1])::uuid, 'student')
);

create policy "storage_students_read_own_files"
on storage.objects for select
to authenticated
using (
  bucket_id = 'lab-submissions'
  and (storage.foldername(name))[3] = auth.uid()::text
);

create policy "storage_reviewers_read_assigned_course_files"
on storage.objects for select
to authenticated
using (
  bucket_id = 'lab-submissions'
  and public.is_course_member(((storage.foldername(name))[1])::uuid, 'reviewer')
);

-- 11. Enable Supabase Realtime on review_drafts and similarity_reports
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'review_drafts'
  ) then
    alter publication supabase_realtime add table public.review_drafts;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'similarity_reports'
  ) then
    alter publication supabase_realtime add table public.similarity_reports;
  end if;
end $$;
