-- ScanMark 10 — dean access through a server-held setup code (no SQL needed to create a dean).
-- The TanStack server function compares the code with the DEAN_SETUP_CODE server secret and,
-- only on a match, calls this function with the verified Auth user id. Browsers cannot call it.

create function public.grant_dean_via_setup_code(_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  u record;
begin
  select au.id, au.email_confirmed_at into u from auth.users au where au.id = _user_id;
  if not found then
    return private.reject('invalid_request', 'Unknown account.');
  end if;
  if u.email_confirmed_at is null then
    return private.reject('email_unconfirmed', 'Confirm your email address first.');
  end if;
  if public.has_role(_user_id, 'student') or exists (select 1 from public.students s where s.user_id = _user_id) then
    return private.reject('student_account', 'Student accounts cannot become dean.');
  end if;
  insert into public.user_roles (user_id, role) values (_user_id, 'dean') on conflict (user_id, role) do nothing;
  update public.role_requests
    set status = 'approved', decided_by = _user_id, decided_at = now()
    where user_id = _user_id and status = 'pending' and requested_role = 'dean';
  return jsonb_build_object('ok', true, 'role', 'dean');
end;
$$;
revoke all on function public.grant_dean_via_setup_code(uuid) from public, anon, authenticated;
grant execute on function public.grant_dean_via_setup_code(uuid) to service_role;
