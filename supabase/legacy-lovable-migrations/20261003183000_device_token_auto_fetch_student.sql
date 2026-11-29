-- Migration: Enable instant device-token based student profile fetching & check-in
-- Allows students who activated their device to scan QR codes, automatically display their profile info, and mark present seamlessly.

-- 1. Helper function to fetch student details by active registered device token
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

  -- Find student with an active device matching the token hash
  select st_sub.id, st_sub.name, st_sub.enrollment_no, st_sub.course, st_sub.semester, st_sub.user_id
  into st
  from public.students st_sub
  join public.student_devices sd on sd.student_id = st_sub.id
  where sd.active = true and sd.token_hash = dh
  limit 1;

  if st.id is null then
    -- Check if student profile exists for current auth.uid() as fallback
    if auth.uid() is not null then
      select id, name, enrollment_no, course, semester, user_id into st
      from public.students where user_id = auth.uid() limit 1;
    end if;
  end if;

  if st.id is not null then
    -- Auto link user_id if authenticated user is missing user_id
    if auth.uid() is not null and st.user_id is null then
      update public.students set user_id = auth.uid() where id = st.id;
    end if;

    -- Check pending rebind requests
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

-- 2. Update check_in function to support device-token based student resolution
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
  has_bound_device boolean;
  has_pending_rebind boolean;
  is_device_bound boolean;
begin
  -- 1. Compute device token hash & fail closed if missing
  if _device_token is null or trim(_device_token) = '' or length(_device_token) < 16 then
    raise exception 'This device is not verified for your account. Request approval from your program coordinator.';
  end if;

  dh := public._sha(_device_token);

  -- 2. Try finding student profile by auth.uid()
  if auth.uid() is not null then
    select * into st from public.students where user_id = auth.uid();
  end if;

  -- 3. If student not found by auth.uid(), find by active bound device token hash
  if st.id is null then
    select st_sub.* into st 
    from public.students st_sub
    join public.student_devices sd on sd.student_id = st_sub.id
    where sd.active = true and sd.token_hash = dh 
    limit 1;
  end if;

  -- 4. If student profile is still missing, auto-link by email / enrollment_no
  if st.id is null and auth.uid() is not null then
    select email into _email from auth.users where id = auth.uid();
    _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
    if _enr <> '' then
      select * into st from public.students where upper(trim(enrollment_no)) = _enr limit 1;
      if st.id is not null then
        update public.students set user_id = auth.uid() where id = st.id;
      else
        insert into public.students (enrollment_no, name, user_id, activated_at)
        values (_enr, coalesce(split_part(_email, '@', 1), 'Student'), auth.uid(), now())
        returning * into st;
      end if;
    end if;
  end if;

  if st.id is null then
    raise exception 'Only student accounts can mark attendance. If you are a student, please activate your account at /activate.';
  end if;

  -- Auto-link user_id if student found by device but user_id is null and auth.uid() is available
  if auth.uid() is not null and st.user_id is null then
    update public.students set user_id = auth.uid() where id = st.id;
  end if;

  -- 5. Verify session
  select * into s from public.sessions where id = _session_id;
  if s.id is null then 
    raise exception 'Invalid attendance link'; 
  end if;
  if s.status <> 'open' or now() >= s.expires_at then 
    raise exception 'This session is closed'; 
  end if;

  -- 6. Verify subject and auto-enroll student if needed
  select * into sub from public.subjects where id = s.subject_id;
  if not exists (select 1 from public.student_subjects where student_id = st.id and upper(trim(subject_code)) = upper(trim(coalesce(sub.code,'')))) then
    insert into public.student_subjects (student_id, subject_code)
    values (st.id, upper(trim(coalesce(sub.code, ''))))
    on conflict (student_id, subject_code) do nothing;
  end if;

  -- 7. Verify claim token window
  w := floor(extract(epoch from now()) / 7)::bigint;
  begin cw := split_part(_claim, '.', 1)::bigint; exception when others then cw := null; end;
  if cw is null or cw > w or w - cw > 17 or split_part(_claim, '.', 2) <> public._token_for(s.secret || ':claim', s.id, cw) then
    raise exception 'Your check-in window expired. Please scan the latest QR code again.'; 
  end if;

  -- 8. Check duplicate attendance
  if exists (select 1 from public.attendance where session_id = s.id and (student_id = st.id or enrollment_no = st.enrollment_no)) then
    raise exception 'You are already marked present for this session'; 
  end if;

  -- 9. HARDENED DEVICE BINDING ENFORCEMENT & FAIL-CLOSED CHECKS
  select exists (select 1 from public.student_devices where student_id = st.id) into has_bound_device;

  if not has_bound_device then
    insert into public.student_devices (student_id, token_hash, ua_hash, active)
    values (st.id, dh, public._sha('first-auto-bound'), true);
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

  -- 10. Check shared device fraud flags
  select student_id into other from public.attendance where session_id = s.id and device_hash = dh and student_id <> st.id limit 1;
  if other is not null then
    insert into public.device_flags(student_id, session_id, kind, reason) values
      (st.id, s.id, 'shared_device', 'Same device tried to check in a second account in this session (rejected)'),
      (other, s.id, 'shared_device', 'Same device was used for another account in this session');
    return jsonb_build_object('error', 'This device was already used by another student in this session. Your check-in was rejected and flagged.');
  end if;

  -- 11. Record cryptographically chained attendance block
  perform pg_advisory_xact_lock(424242);
  select record_hash into prev from public.attendance where record_hash is not null order by block_no desc limit 1;
  prev := coalesce(prev, repeat('0', 64));
  blk := nextval('public.attendance_block_seq');
  h := public._record_hash(blk, prev, s.id, st.enrollment_no, ts);
  b := public.append_block('checkin', jsonb_build_object('enrollment_hash', public._sha(st.enrollment_no), 'subject_code', sub.code,
    'session_id', s.id, 'timestamp', to_char(ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'gps', 'off', 'record_hash', h), coalesce(auth.uid(), st.user_id), 'student');
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name, student_id, marked_at, block_no, record_hash, prev_hash, device_hash, ledger_index)
  values (s.id, s.subject_id, s.teacher_id, st.enrollment_no, coalesce(st.name, 'Student'), st.id, ts, blk, h, prev, dh, b.block_index);

  select count(*) into total from public.sessions se join public.subjects sb on sb.id = se.subject_id where upper(sb.code) = upper(sub.code);
  select count(*) into att from public.attendance a join public.sessions se on se.id = a.session_id join public.subjects sb on sb.id = se.subject_id
    where a.student_id = st.id and upper(sb.code) = upper(sub.code);
    
  return jsonb_build_object('subject', sub.name, 'code', sub.code, 'marked_at', ts, 'block_no', b.block_index,
    'record_hash', h, 'prev_hash', b.previous_hash, 'block_hash', b.block_hash,
    'percent', case when total > 0 then round(att * 100.0 / total) else 100 end);
end $$;

grant execute on function public.check_in(uuid, text, text) to anon, authenticated, service_role;
