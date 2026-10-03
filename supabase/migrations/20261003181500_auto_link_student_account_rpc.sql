-- Migration: Create Security Definer helper to auto-link student account to auth.uid()
-- Resolves "Only student accounts can mark attendance" by bypassing RLS during student linking

create or replace function public.link_my_student_account()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  _uid uuid := auth.uid();
  _email text;
  _enr text;
  st record;
begin
  if _uid is null then
    return jsonb_build_object('ok', false, 'error', 'Not authenticated');
  end if;

  -- 1. Check if student record is already linked to this auth user
  select * into st from public.students where user_id = _uid limit 1;
  if st.id is not null then
    return jsonb_build_object('ok', true, 'student_id', st.id, 'linked', true);
  end if;

  -- 2. Extract enrollment number from user email
  select email into _email from auth.users where id = _uid;
  _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
  _enr := regexp_replace(_enr, '[^A-Z0-9]', '', 'g');

  if _enr = '' then
    return jsonb_build_object('ok', false, 'error', 'No enrollment number found in user credentials');
  end if;

  -- 3. Find matching student record by enrollment number (bypassing RLS)
  select * into st from public.students 
  where upper(regexp_replace(enrollment_no, '[^A-Z0-9]', '', 'g')) = _enr 
  limit 1;

  if st.id is not null then
    update public.students set user_id = _uid where id = st.id;
  else
    insert into public.students (enrollment_no, name, user_id, activated_at)
    values (_enr, _enr, _uid, now())
    returning * into st;
  end if;

  -- 4. Ensure student role is assigned
  insert into public.user_roles (user_id, role)
  values (_uid, 'student')
  on conflict (user_id, role) do nothing;

  return jsonb_build_object('ok', true, 'student_id', st.id, 'linked', true);
end $$;

grant execute on function public.link_my_student_account() to authenticated, anon;
