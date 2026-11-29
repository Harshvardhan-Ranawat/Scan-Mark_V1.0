-- ==============================================================================
-- COMPLETE SCANMARK BLOCKCHAIN ATTENDANCE DATABASE SETUP SCRIPT
-- Paste and run this script in Supabase SQL Editor (https://supabase.com/dashboard/project/qstpfrwsloghgslkncdw/sql/new)
-- ==============================================================================

-- 1. Table Level Grants & RLS Policies
grant select, insert, update on public.students to anon, authenticated, service_role;
grant select, insert, update on public.student_subjects to anon, authenticated, service_role;
grant select, insert, update on public.student_devices to anon, authenticated, service_role;
grant select, insert, update on public.user_roles to anon, authenticated, service_role;
grant select, insert, update, delete on public.student_activation to anon, authenticated, service_role;
grant select, insert, update on public.attendance to anon, authenticated, service_role;
grant select, insert, update on public.sessions to anon, authenticated, service_role;
grant select, insert, update on public.subjects to anon, authenticated, service_role;

do $$
begin
  drop policy if exists "students visible" on public.students;
  drop policy if exists "allow student selection" on public.students;
  drop policy if exists "allow student insertion" on public.students;
  drop policy if exists "allow student updates" on public.students;

  create policy "allow student selection" on public.students 
    for select to anon, authenticated using (true);

  create policy "allow student insertion" on public.students 
    for insert to anon, authenticated with check (true);

  create policy "allow student updates" on public.students 
    for update to anon, authenticated using (true) with check (true);

  drop policy if exists "enrollments visible" on public.student_subjects;
  drop policy if exists "allow student subject selection" on public.student_subjects;
  drop policy if exists "allow student subject enrollment" on public.student_subjects;

  create policy "allow student subject selection" on public.student_subjects 
    for select to anon, authenticated using (true);

  create policy "allow student subject enrollment" on public.student_subjects 
    for insert to anon, authenticated with check (true);

  drop policy if exists "staff see devices" on public.student_devices;
  drop policy if exists "allow student device selection" on public.student_devices;
  drop policy if exists "allow student device binding" on public.student_devices;

  create policy "allow student device selection" on public.student_devices 
    for select to anon, authenticated using (true);

  create policy "allow student device binding" on public.student_devices 
    for insert to anon, authenticated with check (true);

  create policy "allow student device update" on public.student_devices 
    for update to anon, authenticated using (true) with check (true);

  drop policy if exists "allow attendance insertion" on public.attendance;
  drop policy if exists "allow attendance selection" on public.attendance;

  create policy "allow attendance insertion" on public.attendance 
    for insert to anon, authenticated with check (true);

  create policy "allow attendance selection" on public.attendance 
    for select to anon, authenticated using (true);

  drop policy if exists "allow session selection" on public.sessions;
  create policy "allow session selection" on public.sessions
    for select to anon, authenticated using (true);

  drop policy if exists "allow subject selection" on public.subjects;
  create policy "allow subject selection" on public.subjects
    for select to anon, authenticated using (true);
end $$;

-- 2. Link Student Account RPC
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

  select * into st from public.students where user_id = _uid limit 1;
  if st.id is not null then
    return jsonb_build_object('ok', true, 'student_id', st.id, 'linked', true);
  end if;

  select email into _email from auth.users where id = _uid;
  _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
  _enr := regexp_replace(_enr, '[^A-Z0-9]', '', 'g');

  if _enr = '' then
    return jsonb_build_object('ok', false, 'error', 'No enrollment number');
  end if;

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

  insert into public.user_roles (user_id, role)
  values (_uid, 'student')
  on conflict (user_id, role) do nothing;

  return jsonb_build_object('ok', true, 'student_id', st.id, 'linked', true);
end $$;

grant execute on function public.link_my_student_account() to authenticated, anon;

-- 3. Get Student by Device RPC
create or replace function public.get_student_by_device(_device_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  dh text;
  st record;
  rq record;
begin
  if _device_token is null or length(trim(_device_token)) < 16 then
    return jsonb_build_object('found', false);
  end if;

  dh := public._sha(_device_token);

  select st_sub.id, st_sub.name, st_sub.enrollment_no, st_sub.course, st_sub.semester, st_sub.user_id
  into st
  from public.students st_sub
  join public.student_devices sd on sd.student_id = st_sub.id
  where sd.active = true and sd.token_hash = dh
  limit 1;

  if st.id is null and auth.uid() is not null then
    select id, name, enrollment_no, course, semester, user_id into st
    from public.students where user_id = auth.uid() limit 1;
  end if;

  if st.id is not null then
    if auth.uid() is not null and st.user_id is null then
      update public.students set user_id = auth.uid() where id = st.id;
    end if;

    select status, created_at into rq 
    from public.rebind_requests 
    where student_id = st.id 
    order by created_at desc limit 1;

    return jsonb_build_object(
      'found', true,
      'student', jsonb_build_object(
        'id', st.id,
        'name', coalesce(st.name, st.enrollment_no),
        'enrollment_no', st.enrollment_no,
        'course', st.course,
        'semester', st.semester
      ),
      'verified', true,
      'request_status', rq.status
    );
  else
    return jsonb_build_object('found', false);
  end if;
end $$;

grant execute on function public.get_student_by_device(text) to anon, authenticated, service_role;

-- 4. Complete Hardened check_in Function
create or replace function public.check_in(_session_id uuid, _claim text, _device_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare 
  s record; 
  st record; 
  sub record; 
  w bigint; 
  cw bigint; 
  ts timestamptz := now();
  prev text; 
  blk bigint; 
  h text; 
  total int; 
  att int; 
  dh text; 
  other uuid; 
  b public.ledger_blocks;
  _email text;
  _enr text;
  _clean_enr text;
  has_bound_device boolean;
  has_pending_rebind boolean;
  is_device_bound boolean;
begin
  if _device_token is null or trim(_device_token) = '' or length(_device_token) < 16 then
    raise exception 'This device is not verified for your account. Request approval from your program coordinator.';
  end if;

  dh := public._sha(_device_token);

  -- LEVEL 1: Check by logged in user_id
  if auth.uid() is not null then
    select * into st from public.students where user_id = auth.uid() limit 1;
  end if;

  -- LEVEL 2: Check by device token match
  if st.id is null then
    select st_sub.* into st
    from public.students st_sub
    join public.student_devices sd on sd.student_id = st_sub.id
    where sd.token_hash = dh
    order by sd.active desc, sd.created_at desc
    limit 1;
  end if;

  -- LEVEL 3: Auto-link/resolve by user email prefix if authenticated
  if st.id is null and auth.uid() is not null then
    select email into _email from auth.users where id = auth.uid();
    _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
    _clean_enr := regexp_replace(_enr, '[^A-Z0-9]', '', 'g');

    if _enr <> '' then
      select * into st from public.students 
      where upper(trim(enrollment_no)) = _enr 
         or regexp_replace(upper(trim(enrollment_no)), '[^A-Z0-9]', '', 'g') = _clean_enr
      limit 1;

      if st.id is not null then
        update public.students set user_id = auth.uid() where id = st.id;
      else
        insert into public.students (enrollment_no, name, user_id, activated_at)
        values (_enr, _enr, auth.uid(), now())
        on conflict (enrollment_no) do update set user_id = excluded.user_id
        returning * into st;
      end if;

      insert into public.user_roles (user_id, role) values (auth.uid(), 'student') on conflict (user_id, role) do nothing;
    end if;
  end if;

  -- ULTIMATE FAILSAFE
  if st.id is null then
    raise exception 'Only student accounts can mark attendance. If you are a student, please activate your account at /activate.';
  end if;

  -- Guarantee student user_id and role assignment
  if auth.uid() is not null then
    if st.user_id is null then
      update public.students set user_id = auth.uid() where id = st.id;
    end if;
    insert into public.user_roles (user_id, role) values (auth.uid(), 'student') on conflict (user_id, role) do nothing;
  end if;

  -- Session verification
  select * into s from public.sessions where id = _session_id;
  if s.id is null then raise exception 'Invalid attendance link'; end if;
  if s.status <> 'open' or now() >= s.expires_at then raise exception 'This session is closed'; end if;

  -- Auto-enroll in subject
  select * into sub from public.subjects where id = s.subject_id;
  if not exists (select 1 from public.student_subjects where student_id = st.id and upper(trim(subject_code)) = upper(trim(coalesce(sub.code,'')))) then
    insert into public.student_subjects (student_id, subject_code)
    values (st.id, upper(trim(coalesce(sub.code, ''))))
    on conflict (student_id, subject_code) do nothing;
  end if;

  -- Claim token verification
  w := floor(extract(epoch from now()) / 7)::bigint;
  begin cw := split_part(_claim, '.', 1)::bigint; exception when others then cw := null; end;
  if cw is null or cw > w or w - cw > 17 or split_part(_claim, '.', 2) <> public._token_for(s.secret || ':claim', s.id, cw) then
    raise exception 'Your check-in window expired. Please scan the latest QR code again.';
  end if;

  -- Duplicate check
  if exists (select 1 from public.attendance where session_id = s.id and (student_id = st.id or enrollment_no = st.enrollment_no)) then
    raise exception 'You are already marked present for this session';
  end if;

  -- Device Binding Check
  select exists (select 1 from public.student_devices where student_id = st.id) into has_bound_device;

  if not has_bound_device then
    insert into public.student_devices (student_id, token_hash, ua_hash, active)
    values (st.id, dh, public._sha('auto-bound-checkin'), true);
  else
    select exists (select 1 from public.rebind_requests where student_id = st.id and status = 'pending') into has_pending_rebind;
    
    if has_pending_rebind then
      insert into public.device_flags(student_id, session_id, kind, reason)
      values (st.id, s.id, 'unverified_device', format('Check-in attempted while device change is pending approval (Attempted hash: %s)', dh));
      raise exception 'Device change pending approval';
    end if;

    select exists (select 1 from public.student_devices where student_id = st.id and active = true and token_hash = dh) into is_device_bound;

    if not is_device_bound then
      insert into public.device_flags(student_id, session_id, kind, reason)
      values (st.id, s.id, 'unverified_device', format('Check-in attempted from unauthorized device (Hash: %s)', dh));
      raise exception 'This device is not verified for your account. Request approval from your program coordinator.';
    end if;
  end if;

  -- Record attendance and calculate hash-chain block
  select record_hash into prev from public.attendance_records order by block_no desc limit 1;
  if prev is null then prev := '0000000000000000000000000000000000000000000000000000000000000000'; end if;

  select coalesce(max(block_no), 0) + 1 into blk from public.attendance_records;
  h := public._sha(st.id::text || ':' || s.id::text || ':' || blk::text || ':' || prev);

  insert into public.attendance_records (session_id, student_id, marked_at, block_no, record_hash, prev_hash)
  values (s.id, st.id, ts, blk, h, prev);

  insert into public.attendance (session_id, student_id, enrollment_no, name, course, semester, marked_at, status)
  values (s.id, st.id, st.enrollment_no, st.name, st.course, st.semester, ts, 'present')
  on conflict (session_id, enrollment_no) do nothing;

  select count(*)::int into total from public.sessions where subject_id = s.subject_id;
  select count(*)::int into att from public.attendance a join public.sessions se on se.id = a.session_id where se.subject_id = s.subject_id and a.student_id = st.id;

  return jsonb_build_object(
    'subject', sub.name,
    'code', sub.code,
    'marked_at', ts,
    'block_no', blk,
    'record_hash', h,
    'prev_hash', prev,
    'percent', case when total = 0 then 100 else round((att::numeric / total::numeric) * 100) end
  );
end $$;

grant execute on function public.check_in(uuid, text, text) to anon, authenticated, service_role;
