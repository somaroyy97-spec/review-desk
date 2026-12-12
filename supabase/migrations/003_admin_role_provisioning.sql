-- Review Desk — 003 Trusted Administrative Role Provisioning
-- Real reviewer roles MUST ONLY be provisioned through this administrative path (service_role or DB owner).
-- Revoke execute from public/anon/authenticated so students can never self-promote.

create or replace function public.admin_provision_course_member(
  p_user_email text,
  p_course_code text,
  p_role text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_course_id uuid;
  v_membership_id uuid;
begin
  if p_role not in ('student', 'reviewer') then
    raise exception 'Invalid role: %. Must be student or reviewer', p_role;
  end if;

  select id into v_user_id from public.profiles where lower(email) = lower(trim(p_user_email));
  if not found then
    raise exception 'Profile not found for email %', p_user_email;
  end if;

  select id into v_course_id from public.courses where code = p_course_code;
  if not found then
    raise exception 'Course not found for code %', p_course_code;
  end if;

  if p_role = 'reviewer' then
    update public.profiles set global_role = 'reviewer', updated_at = now()
    where id = v_user_id and global_role = 'student';
  end if;

  insert into public.course_memberships (course_id, user_id, role)
  values (v_course_id, v_user_id, p_role)
  on conflict (course_id, user_id)
  do update set role = excluded.role
  returning id into v_membership_id;

  return v_membership_id;
end;
$$;

revoke all on function public.admin_provision_course_member(text, text, text) from public;
revoke all on function public.admin_provision_course_member(text, text, text) from anon;
revoke all on function public.admin_provision_course_member(text, text, text) from authenticated;
grant execute on function public.admin_provision_course_member(text, text, text) to service_role;
