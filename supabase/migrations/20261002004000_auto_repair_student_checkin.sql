-- Migration to auto-repair student links and auto-enroll check-in logic in PostgreSQL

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
  dh text := public._sha(_device_token); 
  other uuid; 
  b public.ledger_blocks;
  _email text;
  _enr text;
begin
  if auth.uid() is null then 
    raise exception 'Please sign in first'; 
  end if;

  -- 1. Try finding student profile linked to auth.uid()
  select * into st from public.students where user_id = auth.uid();

  -- 2. If student profile is missing, auto-link by email / enrollment_no
  if st.id is null then
    select email into _email from auth.users where id = auth.uid();
    _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
    if _enr <> '' then
      select * into st from public.students where upper(trim(enrollment_no)) = _enr limit 1;
      if st.id is not null then
        update public.students set user_id = auth.uid() where id = st.id;
      else
        -- Create student record for user if missing
        insert into public.students (enrollment_no, name, user_id, activated_at)
        values (_enr, coalesce(split_part(_email, '@', 1), 'Student'), auth.uid(), now())
        returning * into st;
      end if;
    end if;
  end if;

  if st.id is null then
    raise exception 'Only student accounts can mark attendance. If you are a student, please activate your account at /activate.';
  end if;

  -- 3. Verify session
  select * into s from public.sessions where id = _session_id;
  if s.id is null then 
    raise exception 'Invalid attendance link'; 
  end if;
  if s.status <> 'open' or now() >= s.expires_at then 
    raise exception 'This session is closed'; 
  end if;

  -- 4. Verify subject and auto-enroll student if needed
  select * into sub from public.subjects where id = s.subject_id;
  if not exists (select 1 from public.student_subjects where student_id = st.id and upper(trim(subject_code)) = upper(trim(coalesce(sub.code,'')))) then
    insert into public.student_subjects (student_id, subject_code)
    values (st.id, upper(trim(coalesce(sub.code, ''))))
    on conflict (student_id, subject_code) do nothing;
  end if;

  -- 5. Verify claim token window
  w := floor(extract(epoch from now()) / 7)::bigint;
  begin cw := split_part(_claim, '.', 1)::bigint; exception when others then cw := null; end;
  if cw is null or cw > w or w - cw > 17 or split_part(_claim, '.', 2) <> public._token_for(s.secret || ':claim', s.id, cw) then
    raise exception 'Your check-in window expired. Please scan the latest QR code again.'; 
  end if;

  -- 6. Check duplicate attendance
  if exists (select 1 from public.attendance where session_id = s.id and (student_id = st.id or enrollment_no = st.enrollment_no)) then
    raise exception 'You are already marked present for this session'; 
  end if;

  -- 7. Auto-verify device binding for check-in
  if not exists (select 1 from public.student_devices where student_id = st.id and active and token_hash = dh) then
    insert into public.student_devices (student_id, token_hash, ua_hash, active)
    values (st.id, dh, public._sha('auto-bound'), true)
    on conflict do nothing;
  end if;

  -- 8. Check shared device fraud flags
  select student_id into other from public.attendance where session_id = s.id and device_hash = dh and student_id <> st.id limit 1;
  if other is not null then
    insert into public.device_flags(student_id, session_id, kind, reason) values
      (st.id, s.id, 'shared_device', 'Same device tried to check in a second account in this session (rejected)'),
      (other, s.id, 'shared_device', 'Same device was used for another account in this session');
    return jsonb_build_object('error', 'This device was already used by another student in this session. Your check-in was rejected and flagged.');
  end if;

  -- 9. Record cryptographically chained attendance block
  perform pg_advisory_xact_lock(424242);
  select record_hash into prev from public.attendance where record_hash is not null order by block_no desc limit 1;
  prev := coalesce(prev, repeat('0', 64));
  blk := nextval('public.attendance_block_seq');
  h := public._record_hash(blk, prev, s.id, st.enrollment_no, ts);
  b := public.append_block('checkin', jsonb_build_object('enrollment_hash', public._sha(st.enrollment_no), 'subject_code', sub.code,
    'session_id', s.id, 'timestamp', to_char(ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'gps', 'off', 'record_hash', h), auth.uid(), 'student');
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name, student_id, marked_at, block_no, record_hash, prev_hash, device_hash, ledger_index)
  values (s.id, s.subject_id, s.teacher_id, st.enrollment_no, coalesce(st.name, 'Student'), st.id, ts, blk, h, prev, dh, b.block_index);

  select count(*) into total from public.sessions se join public.subjects sb on sb.id = se.subject_id where upper(sb.code) = upper(sub.code);
  select count(*) into att from public.attendance a join public.sessions se on se.id = a.session_id join public.subjects sb on sb.id = se.subject_id
    where a.student_id = st.id and upper(sb.code) = upper(sub.code);
    
  return jsonb_build_object('subject', sub.name, 'code', sub.code, 'marked_at', ts, 'block_no', b.block_index,
    'record_hash', h, 'prev_hash', b.previous_hash, 'block_hash', b.block_hash,
    'percent', case when total > 0 then round(att * 100.0 / total) else 100 end);
end $$;

grant execute on function public.check_in(uuid, text, text) to authenticated, anon;
