# RLS Policy & Privilege Matrix — Review Desk

Row Level Security (RLS) is enabled across all PostgreSQL tables exposed via Supabase (`002_rls_and_storage.sql`, `005_rls_and_rpc_fixes.sql`, `006_schema_grants.sql`, `008_reviewer_profile_visibility.sql`, `009_security_audit_and_rate_limits.sql`).

## Helper Functions (`SECURITY DEFINER`, fixed `search_path`)

- `public.is_course_member(p_course_id uuid, p_role text default null)` — checks active membership in `public.course_memberships` (`user_id = auth.uid()`).
- `public.is_reviewer_for_assignment(p_assignment_id uuid)` — verifies caller holds `reviewer` role for the assignment's `course_id`.
- `public.is_reviewer_for_submission_version(p_version_id uuid)` — verifies caller holds `reviewer` role for the version's course.
- `public.is_reviewer_visible_to_caller(p_profile_id uuid)` — prevents infinite RLS recursion while allowing enrolled students to see the name of course reviewers who reviewed their submissions.
- `public.finalize_submission_version(...)` (`007_fix_receipt_gen.sql`, `search_path = public, extensions`) — verifies `auth.uid()` equals `p_student_id` (unless `service_role`), checks enrolled membership in the assignment's course, enforces idempotency keys, locks the submission row (`FOR UPDATE`), and allocates atomic monotonic `version_number` + `RD-XXXXXXXX-VN` receipt.
- `public.admin_provision_course_member(...)` — explicitly revoked from `public`, `anon`, and `authenticated` (`006_schema_grants.sql`); callable strictly by `service_role`.

## Table RLS & Grants Matrix

| Table | `anon` | `authenticated` SQL Grants | `SELECT` Policy | `INSERT` Policy | `UPDATE` / `DELETE` Policy |
| --- | --- | --- | --- | --- | --- |
| `public.profiles` | None | `SELECT`, `UPDATE` | `profiles_select_self_or_course_reviewer`, `profiles_select_course_reviewers_for_members` | None (created via auth/admin sync) | `profiles_update_self_name_only` (self only); no `DELETE` |
| `public.courses` | None | `SELECT` | `courses_select_members` | None (`service_role` only) | None (`service_role` only) |
| `public.course_memberships` | None | `SELECT` | `memberships_select_self_or_course_reviewer` | None (prevents self-enrollment/role escalation) | None (`service_role` only) |
| `public.assignments` | None | `SELECT`, `INSERT`, `UPDATE` | `assignments_select_enrolled` | `assignments_insert_reviewer` | `assignments_update_reviewer`; no `DELETE` |
| `public.submissions` | None | `SELECT`, `UPDATE` | `submissions_select_student_own_or_reviewer` | None direct (created inside `finalize_submission_version`) | `submissions_update_reviewer` (status transitions); no `DELETE` |
| `public.submission_versions` | None | `SELECT` | `versions_select_student_own_or_reviewer` | None direct (created inside `finalize_submission_version`) | Trigger `prevent_submission_version_mutation()` blocks all `UPDATE`/`DELETE` |
| `public.review_decisions` | None | `SELECT`, `INSERT` | `decisions_select_student_own_or_reviewer` | `decisions_insert_reviewer` | Immutable feedback history (no `UPDATE`/`DELETE`) |
| `public.review_drafts` | None | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | `drafts_select_reviewer_only` | `drafts_insert_reviewer_only` | `drafts_update_reviewer_only`, `drafts_delete_reviewer_only` |
| `public.similarity_reports` | None | `SELECT` | `similarity_select_reviewer_only` | `service_role` / server evaluation only | None for `authenticated` |
| `public.rate_limit_buckets` | None | None (`service_role` only) | RLS enabled, no public policies | `service_role` / `public.check_rate_limit` | `service_role` only |
| `public.security_audit_logs` | None | None (`service_role` only) | RLS enabled, no public policies (`service_role` only) | `service_role` only | Trigger `prevent_security_audit_mutation()` blocks `UPDATE`/`DELETE` |

## Storage Bucket Policies (`lab-submissions`, Private)

- `storage_students_upload_own_folder`: `INSERT` restricted to `bucket_id = 'lab-submissions'` where first folder segment equals `auth.uid()::text`.
- `storage_students_read_own_files`: `SELECT` restricted to caller's own folder (`(storage.foldername(name))[1] = auth.uid()::text`).
- `storage_reviewers_read_assigned_course_files`: `SELECT` permitted only when caller passes `is_reviewer_for_assignment((storage.foldername(name))[2]::uuid)`.
- Public bucket access, anonymous object listing, and student cross-folder reads are denied.
