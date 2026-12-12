-- Review Desk — 006 Least-Privilege Schema & Table Grants
-- Ensures service_role and authenticated roles have required SQL privileges (enforced by RLS).

grant usage on schema public to anon, authenticated, service_role;

grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;

-- Explicit least-privilege grants for authenticated users (further gated by RLS policies)
grant select, update on public.profiles to authenticated;
grant select on public.courses to authenticated;
grant select on public.course_memberships to authenticated;
grant select, insert, update on public.assignments to authenticated;
grant select, update on public.submissions to authenticated;
grant select on public.submission_versions to authenticated;
grant select, insert on public.review_decisions to authenticated;
grant select, insert, update, delete on public.review_drafts to authenticated;
grant select on public.similarity_reports to authenticated;

grant execute on function public.is_course_member(uuid, text) to authenticated;
grant execute on function public.is_reviewer_for_assignment(uuid) to authenticated;
grant execute on function public.is_reviewer_for_submission_version(uuid) to authenticated;
grant execute on function public.finalize_submission_version(uuid, uuid, text, text, text, text, bigint, text, text) to authenticated;

-- Ensure admin_provision_course_member stays strictly restricted to service_role
revoke all on function public.admin_provision_course_member(text, text, text) from public, anon, authenticated;
grant execute on function public.admin_provision_course_member(text, text, text) to service_role;
