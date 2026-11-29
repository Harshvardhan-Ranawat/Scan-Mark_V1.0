-- Migration to allow student activation via security definer RPC function and public RLS policies

-- 1. RLS Insert & Select Policies for Activation Tables
do $$
begin
  -- Allow subject lookup for activation
  if not exists (select 1 from pg_policies where tablename = 'subjects' and policyname = 'allow subject code lookup for activation') then
    create policy "allow subject code lookup for activation" on public.subjects for select to anon, authenticated using (true);
  end if;

  -- Allow student profile insertion
  if not exists (select 1 from pg_policies where tablename = 'students' and policyname = 'allow student activation insert') then
    create policy "allow student activation insert" on public.students for insert to anon, authenticated with check (true);
  end if;

  -- Allow student profile update
  if not exists (select 1 from pg_policies where tablename = 'students' and policyname = 'allow student activation update') then
    create policy "allow student activation update" on public.students for update to anon, authenticated using (true);
  end if;

  -- Allow student subject enrollment
  if not exists (select 1 from pg_policies where tablename = 'student_subjects' and policyname = 'allow student subject enrollment') then
    create policy "allow student subject enrollment" on public.student_subjects for insert to anon, authenticated with check (true);
  end if;

  -- Allow student device binding
  if not exists (select 1 from pg_policies where tablename = 'student_devices' and policyname = 'allow student device binding') then
    create policy "allow student device binding" on public.student_devices for insert to anon, authenticated with check (true);
  end if;

  -- Allow student role assignment
  if not exists (select 1 from pg_policies where tablename = 'user_roles' and policyname = 'allow student role assignment') then
    create policy "allow student role assignment" on public.user_roles for insert to anon, authenticated with check (true);
  end if;
end $$;

-- 2. Security Definer helper to verify activation codes without RLS blocking
create or replace function public.verify_activation_code(_code text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  sub record;
begin
  select id, name, code into sub 
  from public.subjects 
  where upper(trim(code)) = upper(trim(_code)) 
     or upper(trim(coalesce(activation_code, ''))) = upper(trim(_code))
  limit 1;

  if sub.id is not null then
    return jsonb_build_object(
      'found', true,
      'id', sub.id,
      'name', sub.name,
      'code', sub.code
    );
  else
    return jsonb_build_object('found', false);
  end if;
end $$;

grant execute on function public.verify_activation_code(text) to anon, authenticated, service_role;

-- 3. Security Definer function for complete student account activation
create or replace function public.activate_student_account(
  _enrollment text,
  _name text,
  _course text,
  _semester text,
  _code text,
  _user_id uuid,
  _device_token_hash text,
  _ua_hash text
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  sub record;
  act record;
  st_id uuid;
  existing_user_id uuid;
  subject_code text;
begin
  _enrollment := upper(trim(_enrollment));
  _code := upper(trim(_code));

  -- Find subject matching activation code or subject code
  select id, code into sub 
  from public.subjects 
  where upper(trim(code)) = _code 
     or upper(trim(coalesce(activation_code, ''))) = _code
  limit 1;

  if sub.id is not null then
    subject_code := upper(trim(sub.code));
  else
    -- Check student_activation table for pre-assigned individual codes
    select student_id into act from public.student_activation where upper(trim(code)) = _code limit 1;
    if act.student_id is not null then
      st_id := act.student_id;
    else
      subject_code := _code;
    end if;
  end if;

  if subject_code is null then
    subject_code := _code;
  end if;

  -- Find existing student if any
  if st_id is null then
    select id, user_id into st_id, existing_user_id from public.students where upper(enrollment_no) = _enrollment limit 1;
  else
    select user_id into existing_user_id from public.students where id = st_id;
  end if;

  if existing_user_id is not null then
    return jsonb_build_object('ok', false, 'error', 'This enrollment number is already activated. Please sign in on the check-in page.');
  end if;

  -- Create or update student record
  if st_id is not null then
    update public.students set name = _name, course = _course, semester = _semester, user_id = _user_id, activated_at = now() where id = st_id;
  else
    insert into public.students (enrollment_no, name, course, semester, user_id, activated_at)
    values (_enrollment, _name, _course, _semester, _user_id, now())
    returning id into st_id;
  end if;

  -- Auto enroll in subject
  if subject_code is not null then
    insert into public.student_subjects (student_id, subject_code)
    values (st_id, subject_code)
    on conflict (student_id, subject_code) do nothing;
  end if;

  -- Assign user role
  insert into public.user_roles (user_id, role)
  values (_user_id, 'student')
  on conflict (user_id, role) do nothing;

  -- Register device
  insert into public.student_devices (student_id, token_hash, ua_hash, active)
  values (st_id, _device_token_hash, _ua_hash, true);

  -- Cleanup activation code if used
  if act.student_id is not null then
    delete from public.student_activation where student_id = act.student_id;
  end if;

  return jsonb_build_object('ok', true, 'student_id', st_id);
end $$;

grant execute on function public.activate_student_account to anon, authenticated, service_role;
