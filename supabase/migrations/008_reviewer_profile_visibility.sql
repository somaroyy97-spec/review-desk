-- Review Desk — 008 Security-Definer Helper for Course Reviewer Profile Visibility
-- Allows enrolled students to read the display name of assigned course reviewers on published decisions
-- without exposing other students' profiles or course_memberships rows.

create or replace function public.is_reviewer_visible_to_caller(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.course_memberships cm_me
    join public.course_memberships cm_rev on cm_me.course_id = cm_rev.course_id
    where cm_me.user_id = auth.uid()
      and cm_rev.user_id = p_profile_id
      and cm_rev.role = 'reviewer'
  );
$$;

grant execute on function public.is_reviewer_visible_to_caller(uuid) to authenticated;

drop policy if exists "profiles_select_course_reviewers_for_members" on public.profiles;
create policy "profiles_select_course_reviewers_for_members"
on public.profiles for select
using (public.is_reviewer_visible_to_caller(id));
