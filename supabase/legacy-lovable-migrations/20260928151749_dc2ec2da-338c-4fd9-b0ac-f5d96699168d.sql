create table public.ledger_blocks (
  block_index bigint primary key,
  ts timestamptz not null default now(),
  block_type text not null check (block_type in ('genesis','checkin','session_finalized','session_approved','session_ratified','roster_enrolled','device_rebound','correction','revocation')),
  payload jsonb not null,
  payload_hash text not null,
  previous_hash text not null,
  block_hash text not null,
  signer_user_id uuid,
  signer_role text not null
);
grant select on public.ledger_blocks to authenticated;
grant all on public.ledger_blocks to service_role;
alter table public.ledger_blocks enable row level security;
create policy "signed-in users read ledger" on public.ledger_blocks for select to authenticated using (true);

create or replace function public._ledger_immutable() returns trigger language plpgsql set search_path = public as $$
begin raise exception 'Ledger blocks cannot be changed or deleted'; end $$;
create trigger ledger_no_update before update or delete on public.ledger_blocks for each row execute function public._ledger_immutable();
create trigger ledger_no_truncate before truncate on public.ledger_blocks for each statement execute function public._ledger_immutable();

create or replace function public._block_hash(_i bigint, _ts timestamptz, _type text, _ph text, _prev text)
returns text language sql immutable set search_path = public as $$
  select public._sha(_i::text || '|' || to_char(_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || _type || '|' || _ph || '|' || _prev)
$$;

-- The single append point for the ledger (swap this for a smart-contract call later)
create or replace function public.append_block(_type text, _payload jsonb, _signer uuid, _role text)
returns public.ledger_blocks language plpgsql security definer set search_path = public as $$
declare last record; i bigint; ts timestamptz := now(); ph text; bh text; r public.ledger_blocks;
begin
  perform pg_advisory_xact_lock(777001);
  select block_index, block_hash into last from public.ledger_blocks order by block_index desc limit 1;
  i := coalesce(last.block_index, -1) + 1;
  ph := public._sha(_payload::text);
  bh := public._block_hash(i, ts, _type, ph, coalesce(last.block_hash, repeat('0', 64)));
  insert into public.ledger_blocks values (i, ts, _type, _payload, ph, coalesce(last.block_hash, repeat('0', 64)), bh, _signer, _role)
  returning * into r;
  return r;
end $$;
revoke execute on function public.append_block(text, jsonb, uuid, text) from public, anon, authenticated;

select public.append_block('genesis', '{"system":"ScanMark attendance ledger"}'::jsonb, null, 'system');

alter table public.attendance add column ledger_index bigint references public.ledger_blocks(block_index);

-- Staff oversight read access
create policy "oversight reads sessions" on public.sessions for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean'));
create policy "oversight reads subjects" on public.subjects for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean'));
create policy "oversight reads attendance" on public.attendance for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean'));

-- Status changes only through workflow functions
create or replace function public._guard_session_status() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status is distinct from old.status and coalesce(current_setting('app.status_ok', true), '') <> '1' then
    raise exception 'Session status can only change through the approval workflow'; end if;
  if new.secret is distinct from old.secret or new.expires_at is distinct from old.expires_at or new.started_at is distinct from old.started_at then
    raise exception 'Session timing cannot be edited'; end if;
  return new;
end $$;
create trigger sessions_status_guard before update on public.sessions for each row execute function public._guard_session_status();

create or replace function public._set_status(_sid uuid, _to text, _signer uuid, _role text)
returns void language plpgsql security definer set search_path = public as $$
declare n int; agg text; sub record;
begin
  select count(*), public._sha(coalesce(string_agg(record_hash, ',' order by marked_at), '')) into n, agg from public.attendance where session_id = _sid;
  select sb.code into sub from public.sessions se join public.subjects sb on sb.id = se.subject_id where se.id = _sid;
  perform set_config('app.status_ok', '1', true);
  update public.sessions set status = _to where id = _sid;
  perform set_config('app.status_ok', '', true);
  perform public.append_block('session_' || _to, jsonb_build_object('session_id', _sid, 'subject_code', sub.code, 'present', n, 'records_hash', agg), _signer, _role);
end $$;
revoke execute on function public._set_status(uuid, text, uuid, text) from public, anon, authenticated;

create or replace function public.end_session(_session_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.sessions where id = _session_id and teacher_id = auth.uid() and status = 'open') then
    raise exception 'Only the faculty who started an open session can end it'; end if;
  perform public._set_status(_session_id, 'finalized', auth.uid(), 'faculty');
end $$;
create or replace function public.approve_session(_session_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role(auth.uid(),'coordinator') then raise exception 'Only the program coordinator can approve'; end if;
  if not exists (select 1 from public.sessions where id = _session_id and status = 'finalized') then raise exception 'Session is not finalized'; end if;
  perform public._set_status(_session_id, 'approved', auth.uid(), 'coordinator');
end $$;
create or replace function public.ratify_session(_session_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role(auth.uid(),'dean') then raise exception 'Only the dean can ratify'; end if;
  if not exists (select 1 from public.sessions where id = _session_id and status = 'approved') then raise exception 'Session is not approved yet'; end if;
  perform public._set_status(_session_id, 'ratified', auth.uid(), 'dean');
end $$;

create or replace function public._expire_open(_subject_id uuid, _session_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select id from public.sessions where status = 'open' and expires_at <= now()
    and (_subject_id is null or subject_id = _subject_id) and (_session_id is null or id = _session_id) loop
    perform public._set_status(r.id, 'finalized', null, 'system');
  end loop;
end $$;
revoke execute on function public._expire_open(uuid, uuid) from public, anon, authenticated;

create or replace function public.start_session(_subject_id uuid, _minutes int default 60)
returns uuid language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if not exists (select 1 from public.subjects where id = _subject_id and teacher_id = auth.uid()) then raise exception 'Subject not found'; end if;
  perform public._expire_open(_subject_id, null);
  select id into sid from public.sessions where subject_id = _subject_id and status = 'open';
  if sid is not null then return sid; end if;
  insert into public.sessions(subject_id, teacher_id, started_at, expires_at)
  values (_subject_id, auth.uid(), now(), now() + make_interval(mins => greatest(5, least(coalesce(_minutes,60), 480))))
  returning id into sid;
  return sid;
end $$;

create or replace function public.qr_state(_session_id uuid)
returns table(token text, seconds_left double precision, status text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare s record; e double precision; w bigint;
begin
  if not exists (select 1 from public.sessions where id = _session_id and teacher_id = auth.uid()) then raise exception 'Session not found'; end if;
  perform public._expire_open(null, _session_id);
  select * into s from public.sessions where id = _session_id;
  e := extract(epoch from clock_timestamp());
  w := floor(e / 7)::bigint;
  return query select case when s.status = 'open' then public._token_for(s.secret, s.id, w) end,
    ((w + 1) * 7 - e)::double precision, s.status, s.expires_at;
end $$;

-- Check-in now also writes a ledger block
create or replace function public.check_in(_session_id uuid, _claim text, _device_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; st record; sub record; w bigint; cw bigint; ts timestamptz := now();
  prev text; blk bigint; h text; total int; att int; dh text := public._sha(_device_token); other uuid; b public.ledger_blocks;
begin
  if auth.uid() is null then raise exception 'Please sign in first'; end if;
  select * into st from public.students where user_id = auth.uid();
  if not found then raise exception 'Only student accounts can mark attendance'; end if;
  select * into s from public.sessions where id = _session_id;
  if not found then raise exception 'Invalid attendance link'; end if;
  if s.status <> 'open' or now() >= s.expires_at then raise exception 'This session is closed'; end if;
  select * into sub from public.subjects where id = s.subject_id;
  if not exists (select 1 from public.student_subjects where student_id = st.id and subject_code = upper(trim(coalesce(sub.code,'')))) then
    raise exception 'You are not enrolled in %', sub.name; end if;
  w := floor(extract(epoch from now()) / 7)::bigint;
  begin cw := split_part(_claim, '.', 1)::bigint; exception when others then cw := null; end;
  if cw is null or cw > w or w - cw > 17 or split_part(_claim, '.', 2) <> public._token_for(s.secret || ':claim', s.id, cw) then
    raise exception 'Your check-in window expired. Please scan the latest QR code again.'; end if;
  if exists (select 1 from public.attendance where session_id = s.id and (student_id = st.id or enrollment_no = st.enrollment_no)) then
    raise exception 'You are already marked present for this session'; end if;
  if not exists (select 1 from public.student_devices where student_id = st.id and active and token_hash = dh) then
    raise exception 'This device is not verified. Request approval from your program coordinator.'; end if;
  select student_id into other from public.attendance where session_id = s.id and device_hash = dh and student_id <> st.id limit 1;
  if other is not null then
    insert into public.device_flags(student_id, session_id, kind, reason) values
      (st.id, s.id, 'shared_device', 'Same device tried to check in a second account in this session (rejected)'),
      (other, s.id, 'shared_device', 'Same device was used for another account in this session');
    return jsonb_build_object('error', 'This device was already used by another student in this session. Your check-in was rejected and flagged.');
  end if;
  perform pg_advisory_xact_lock(424242);
  select record_hash into prev from public.attendance where record_hash is not null order by block_no desc limit 1;
  prev := coalesce(prev, repeat('0', 64));
  blk := nextval('public.attendance_block_seq');
  h := public._record_hash(blk, prev, s.id, st.enrollment_no, ts);
  b := public.append_block('checkin', jsonb_build_object('enrollment_hash', public._sha(st.enrollment_no), 'subject_code', sub.code,
    'session_id', s.id, 'timestamp', to_char(ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'gps', 'off', 'record_hash', h), auth.uid(), 'student');
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name, student_id, marked_at, block_no, record_hash, prev_hash, device_hash, ledger_index)
  values (s.id, s.subject_id, s.teacher_id, st.enrollment_no, st.name, st.id, ts, blk, h, prev, dh, b.block_index);
  select count(*) into total from public.sessions se join public.subjects sb on sb.id = se.subject_id where upper(sb.code) = upper(sub.code);
  select count(*) into att from public.attendance a join public.sessions se on se.id = a.session_id join public.subjects sb on sb.id = se.subject_id
    where a.student_id = st.id and upper(sb.code) = upper(sub.code);
  return jsonb_build_object('subject', sub.name, 'code', sub.code, 'marked_at', ts, 'block_no', b.block_index,
    'record_hash', h, 'prev_hash', b.previous_hash, 'block_hash', b.block_hash,
    'percent', case when total > 0 then round(att * 100.0 / total) else 100 end);
end $$;

-- Verify one ledger block (and its attendance record, if any)
drop function if exists public.verify_record(bigint);
create or replace function public.verify_record(_block bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b record; p record; a record; block_ok boolean; link_ok boolean; rec_ok boolean := true;
begin
  select * into b from public.ledger_blocks where block_index = _block;
  if not found then return jsonb_build_object('valid', false, 'reason', 'Block not found'); end if;
  select block_hash into p from public.ledger_blocks where block_index = _block - 1;
  block_ok := b.payload_hash = public._sha(b.payload::text) and b.block_hash = public._block_hash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash);
  link_ok := b.previous_hash = coalesce(p.block_hash, repeat('0', 64));
  if b.block_type = 'checkin' then
    select * into a from public.attendance where ledger_index = _block;
    rec_ok := found and a.record_hash = b.payload->>'record_hash'
      and a.record_hash = public._record_hash(a.block_no, a.prev_hash, a.session_id, a.enrollment_no, a.marked_at);
  end if;
  return jsonb_build_object('valid', block_ok and link_ok and rec_ok, 'block_ok', block_ok, 'link_ok', link_ok, 'record_ok', rec_ok);
end $$;

-- Ledger blocks for roster uploads and approved phone changes
create or replace function public.import_roster(_rows jsonb)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb; sid uuid; n int := 0; code text; enrs text[] := '{}';
begin
  if not (public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean')) then
    raise exception 'Only coordinators can upload rosters'; end if;
  if jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) > 5000 then raise exception 'Invalid roster'; end if;
  for r in select * from jsonb_array_elements(_rows) loop
    if coalesce(trim(r->>'enrollment_no'),'') = '' or coalesce(trim(r->>'name'),'') = '' then continue; end if;
    if length(trim(r->>'enrollment_no')) > 40 or length(trim(r->>'name')) > 100 then continue; end if;
    insert into public.students(enrollment_no, name, course, semester)
    values (upper(trim(r->>'enrollment_no')), trim(r->>'name'), nullif(trim(r->>'course'),''), nullif(trim(r->>'semester'),''))
    on conflict (enrollment_no) do update set name = excluded.name, course = excluded.course, semester = excluded.semester
    returning id into sid;
    delete from public.student_subjects where student_id = sid;
    insert into public.student_subjects(student_id, subject_code)
    select distinct sid, upper(trim(c)) from regexp_split_to_table(coalesce(r->>'subject_codes',''), '[;|,\s]+') c where trim(c) <> ''
    on conflict do nothing;
    if not exists (select 1 from public.students where id = sid and user_id is not null)
       and not exists (select 1 from public.student_activation where student_id = sid) then
      code := upper(substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 8));
      insert into public.student_activation(student_id, code) values (sid, code);
    end if;
    enrs := enrs || public._sha(upper(trim(r->>'enrollment_no')));
    n := n + 1;
  end loop;
  if n > 0 then
    perform public.append_block('roster_enrolled', jsonb_build_object('count', n, 'enrollments_hash', public._sha(array_to_string(enrs, ','))), auth.uid(),
      case when public.has_role(auth.uid(),'coordinator') then 'coordinator' else 'dean' end);
  end if;
  return n;
end $$;

create or replace function public.decide_rebind(_request_id uuid, _approve boolean)
returns void language plpgsql security definer set search_path = public as $$
declare rq record; r text;
begin
  if public.has_role(auth.uid(),'coordinator') then r := 'coordinator';
  elsif public.has_role(auth.uid(),'dean') then r := 'dean';
  else raise exception 'Only the program coordinator or dean can decide'; end if;
  select * into rq from public.rebind_requests where id = _request_id for update;
  if not found or rq.status <> 'pending' then raise exception 'Request is not pending'; end if;
  update public.rebind_requests set status = case when _approve then 'approved' else 'rejected' end,
    decided_by = auth.uid(), decided_role = r, decided_at = now() where id = _request_id;
  if _approve then
    update public.student_devices set active = false, revoked_at = now() where student_id = rq.student_id and active;
    insert into public.student_devices(student_id, token_hash, ua_hash) values (rq.student_id, rq.new_token_hash, rq.new_ua_hash);
    perform public.append_block('device_rebound', jsonb_build_object('request_id', rq.id,
      'enrollment_hash', public._sha((select enrollment_no from public.students where id = rq.student_id)), 'device_hash', rq.new_token_hash), auth.uid(), r);
  end if;
end $$;

-- Verify the whole chain; returns first broken block or null
create or replace function public.verify_chain()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b record; prev text := repeat('0', 64); n int := 0;
begin
  for b in select * from public.ledger_blocks order by block_index loop
    if b.previous_hash <> prev or b.payload_hash <> public._sha(b.payload::text)
       or b.block_hash <> public._block_hash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash) then
      return jsonb_build_object('valid', false, 'broken_at', b.block_index, 'checked', n);
    end if;
    prev := b.block_hash; n := n + 1;
  end loop;
  return jsonb_build_object('valid', true, 'checked', n);
end $$;

revoke execute on function public.end_session(uuid), public.approve_session(uuid), public.ratify_session(uuid), public.verify_chain(),
  public.verify_record(bigint), public.start_session(uuid, int), public.qr_state(uuid), public.check_in(uuid, text, text), public.import_roster(jsonb), public.decide_rebind(uuid, boolean) from public, anon;
grant execute on function public.end_session(uuid), public.approve_session(uuid), public.ratify_session(uuid), public.verify_chain(),
  public.verify_record(bigint), public.start_session(uuid, int), public.qr_state(uuid), public.check_in(uuid, text, text), public.import_roster(jsonb), public.decide_rebind(uuid, boolean) to authenticated;