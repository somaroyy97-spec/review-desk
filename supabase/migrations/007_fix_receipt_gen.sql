-- Review Desk — 007 Fix receipt code generation in finalize_submission_version
-- On Supabase, pgcrypto lives in the `extensions` schema, so `search_path = public` could not resolve `gen_random_bytes`.
-- Using core Postgres `gen_random_uuid()` and including `extensions` in search_path makes receipt generation schema-independent.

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
set search_path = public, extensions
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
  if auth.uid() is not null then
    if p_student_id <> auth.uid() then
      raise exception 'Authenticated caller cannot submit on behalf of another student';
    end if;
  end if;

  select * into v_assignment from public.assignments where id = p_assignment_id;
  if not found then
    raise exception 'Assignment not found';
  end if;

  if auth.uid() is not null and not public.is_course_member(v_assignment.course_id, 'student') then
    raise exception 'Only enrolled students in this course can submit coursework';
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

  insert into public.submissions (assignment_id, student_id, latest_version_number, status)
  values (p_assignment_id, p_student_id, 0, 'not_submitted')
  on conflict (assignment_id, student_id) do nothing;

  select * into v_submission
  from public.submissions
  where assignment_id = p_assignment_id and student_id = p_student_id
  for update;

  select * into v_existing
  from public.submission_versions
  where submission_id = v_submission.id and idempotency_key = p_idempotency_key;

  if found then
    return v_existing;
  end if;

  v_next_version := v_submission.latest_version_number + 1;
  v_receipt := 'RD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)) || '-V' || v_next_version;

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
