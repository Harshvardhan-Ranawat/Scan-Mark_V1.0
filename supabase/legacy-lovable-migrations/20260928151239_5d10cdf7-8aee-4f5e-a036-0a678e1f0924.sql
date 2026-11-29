create table public.student_devices (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  token_hash text not null,
  ua_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create table public.rebind_requests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  reason text not null,
  new_token_hash text not null,
  new_ua_hash text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid,
  decided_role text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.device_flags (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  session_id uuid references public.sessions(id) on delete set null,
  kind text not null,
  reason text not null,
  created_at timestamptz not null default now()
);
grant select on public.student_devices, public.rebind_requests, public.device_flags to authenticated;
grant all on public.student_devices, public.rebind_requests, public.device_flags to service_role;
alter table public.student_devices enable row level security;
alter table public.rebind_requests enable row level security;
alter table public.device_flags enable row level security;
create policy "staff see devices" on public.student_devices for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean'));
create policy "see rebind requests" on public.rebind_requests for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean') or student_id = public.my_student_id());
create policy "staff see flags" on public.device_flags for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean') or public.faculty_sees_student(student_id));

alter table public.attendance add column device_hash text;

create or replace function public._sha(_t text) returns text language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(coalesce(_t,''), 'sha256'), 'hex') $$;

create or replace function public.device_status(_device_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare sid uuid := public.my_student_id(); rq record;
begin
  if sid is null then return jsonb_build_object('student', false); end if;
  select status, created_at, decided_at into rq from public.rebind_requests where student_id = sid order by created_at desc limit 1;
  return jsonb_build_object('student', true,
    'verified', exists (select 1 from public.student_devices where student_id = sid and active and token_hash = public._sha(_device_token)),
    'request_status', rq.status, 'decided_at', rq.decided_at);
end $$;

create or replace function public.request_rebind(_device_token text, _ua text, _reason text)
returns void language plpgsql security definer set search_path = public as $$
declare sid uuid := public.my_student_id(); n int;
begin
  if sid is null then raise exception 'Only student accounts can request a device change'; end if;
  if length(trim(coalesce(_reason,''))) not between 3 and 500 then raise exception 'Please give a short reason'; end if;
  if length(coalesce(_device_token,'')) < 16 then raise exception 'Invalid device'; end if;
  if exists (select 1 from public.rebind_requests where student_id = sid and status = 'pending') then
    raise exception 'You already have a pending request'; end if;
  update public.student_devices set active = false, revoked_at = now() where student_id = sid and active;
  insert into public.rebind_requests(student_id, reason, new_token_hash, new_ua_hash)
  values (sid, trim(_reason), public._sha(_device_token), public._sha(_ua));
  if exists (select 1 from public.sessions se join public.subjects sb on sb.id = se.subject_id
             join public.student_subjects ss on ss.subject_code = upper(sb.code) and ss.student_id = sid
             where abs(extract(epoch from (now() - se.started_at))) <= 1800) then
    insert into public.device_flags(student_id, kind, reason) values (sid, 'rebind_near_session', 'Device change requested within 30 minutes of a session start');
  end if;
  select count(*) into n from public.rebind_requests where student_id = sid and created_at > now() - interval '6 months';
  if n > 2 then
    insert into public.device_flags(student_id, kind, reason) values (sid, 'frequent_rebind', format('%s device changes requested this semester', n));
  end if;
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
  end if;
end $$;

drop function public.check_in(uuid, text);
create or replace function public.check_in(_session_id uuid, _claim text, _device_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; st record; sub record; w bigint; cw bigint; ts timestamptz := now();
  prev text; blk bigint; h text; total int; att int; dh text := public._sha(_device_token); other uuid;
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
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name, student_id, marked_at, block_no, record_hash, prev_hash, device_hash)
  values (s.id, s.subject_id, s.teacher_id, st.enrollment_no, st.name, st.id, ts, blk, h, prev, dh);
  select count(*) into total from public.sessions se join public.subjects sb on sb.id = se.subject_id where upper(sb.code) = upper(sub.code);
  select count(*) into att from public.attendance a join public.sessions se on se.id = a.session_id join public.subjects sb on sb.id = se.subject_id
    where a.student_id = st.id and upper(sb.code) = upper(sub.code);
  return jsonb_build_object('subject', sub.name, 'code', sub.code, 'marked_at', ts, 'block_no', blk,
    'record_hash', h, 'prev_hash', prev, 'percent', case when total > 0 then round(att * 100.0 / total) else 100 end);
end $$;

revoke execute on function public.device_status(text), public.request_rebind(text, text, text), public.decide_rebind(uuid, boolean), public.check_in(uuid, text, text) from public, anon;
grant execute on function public.device_status(text), public.request_rebind(text, text, text), public.decide_rebind(uuid, boolean), public.check_in(uuid, text, text) to authenticated;