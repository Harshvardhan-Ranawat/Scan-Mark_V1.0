create type public.app_role as enum ('student','faculty','coordinator','dean');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  role public.app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;

create policy "read own roles" on public.user_roles for select to authenticated
  using (user_id = auth.uid() or public.has_role(auth.uid(), 'dean'));

create or replace function public.ensure_staff_role()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  if not exists (select 1 from public.user_roles where user_id = auth.uid()) then
    insert into public.user_roles(user_id, role) values (auth.uid(), 'faculty');
  end if;
end $$;

alter table public.subjects add column course text, add column semester text;

create table public.students (
  id uuid primary key default gen_random_uuid(),
  enrollment_no text not null unique,
  name text not null,
  course text,
  semester text,
  user_id uuid unique,
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.student_subjects (
  student_id uuid not null references public.students(id) on delete cascade,
  subject_code text not null,
  primary key (student_id, subject_code)
);
create table public.student_activation (
  student_id uuid primary key references public.students(id) on delete cascade,
  code text not null
);
grant select on public.students, public.student_subjects, public.student_activation to authenticated;
grant all on public.students, public.student_subjects, public.student_activation to service_role;
alter table public.students enable row level security;
alter table public.student_subjects enable row level security;
alter table public.student_activation enable row level security;

create or replace function public.my_student_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.students where user_id = auth.uid()
$$;
create or replace function public.faculty_sees_student(_sid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.student_subjects ss join public.subjects sub on upper(sub.code) = ss.subject_code
    where ss.student_id = _sid and sub.teacher_id = auth.uid())
$$;

create policy "students visible" on public.students for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean')
  or user_id = auth.uid() or public.faculty_sees_student(id));
create policy "enrollments visible" on public.student_subjects for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean')
  or student_id = public.my_student_id() or public.faculty_sees_student(student_id));
create policy "coordinator sees codes" on public.student_activation for select to authenticated using (
  public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean'));

create or replace function public.update_updated_at_column() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end $$;
create trigger students_updated before update on public.students for each row execute function public.update_updated_at_column();

-- Sessions
alter table public.sessions
  add column status text not null default 'open' check (status in ('open','finalized','approved','ratified')),
  add column started_at timestamptz not null default now(),
  add column expires_at timestamptz not null default (now() + interval '60 minutes');
update public.sessions set status = case when active then 'open' else 'finalized' end, started_at = created_at;
update public.sessions s set status = 'finalized' where status = 'open' and exists (
  select 1 from public.sessions s2 where s2.subject_id = s.subject_id and s2.status = 'open' and s2.created_at > s.created_at);
drop function if exists public.claim_attendance(uuid, text);
drop function if exists public.mark_attendance(uuid, text, text, text);
drop function if exists public.session_info(uuid);
drop function if exists public.current_qr_token(uuid);
alter table public.sessions drop column active;
create unique index one_open_session_per_subject on public.sessions(subject_id) where status = 'open';

-- Attendance chain
alter table public.attendance
  add column student_id uuid references public.students(id) on delete set null,
  add column block_no bigint unique,
  add column record_hash text,
  add column prev_hash text;
create sequence public.attendance_block_seq;
create policy "student reads own attendance" on public.attendance for select to authenticated
  using (student_id = public.my_student_id());

create or replace function public.start_session(_subject_id uuid, _minutes int default 60)
returns uuid language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if not exists (select 1 from public.subjects where id = _subject_id and teacher_id = auth.uid()) then
    raise exception 'Subject not found'; end if;
  update public.sessions set status = 'finalized' where subject_id = _subject_id and status = 'open' and expires_at <= now();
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
  select * into s from public.sessions where id = _session_id and teacher_id = auth.uid();
  if not found then raise exception 'Session not found'; end if;
  if s.status = 'open' and now() >= s.expires_at then
    update public.sessions set status = 'finalized' where id = s.id; s.status := 'finalized';
  end if;
  e := extract(epoch from clock_timestamp());
  w := floor(e / 7)::bigint;
  return query select case when s.status = 'open' then public._token_for(s.secret, s.id, w) end,
    ((w + 1) * 7 - e)::double precision, s.status, s.expires_at;
end $$;

create or replace function public.checkin_info(_session_id uuid)
returns table(subject_name text, subject_code text, open boolean)
language sql stable security definer set search_path = public as $$
  select sub.name, sub.code, (s.status = 'open' and now() < s.expires_at)
  from public.sessions s join public.subjects sub on sub.id = s.subject_id where s.id = _session_id
$$;

create or replace function public.claim_checkin(_session_id uuid, _token text)
returns text language plpgsql stable security definer set search_path = public as $$
declare s record; w bigint;
begin
  select * into s from public.sessions where id = _session_id;
  if not found then raise exception 'Invalid attendance link'; end if;
  if s.status <> 'open' or now() >= s.expires_at then raise exception 'This session is closed'; end if;
  w := floor(extract(epoch from now()) / 7)::bigint;
  if coalesce(_token,'') not in (public._token_for(s.secret, s.id, w), public._token_for(s.secret, s.id, w - 1)) then
    raise exception 'QR code expired. Please scan the latest code.'; end if;
  return w::text || '.' || public._token_for(s.secret || ':claim', s.id, w);
end $$;

create or replace function public._record_hash(_blk bigint, _prev text, _sid uuid, _enr text, _ts timestamptz)
returns text language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(_blk::text || '|' || _prev || '|' || _sid::text || '|' || _enr || '|' ||
    to_char(_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'sha256'), 'hex')
$$;

create or replace function public.check_in(_session_id uuid, _claim text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; st record; sub record; w bigint; cw bigint; ts timestamptz := now();
  prev text; blk bigint; h text; total int; att int;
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
  perform pg_advisory_xact_lock(424242);
  select record_hash into prev from public.attendance where record_hash is not null order by block_no desc limit 1;
  prev := coalesce(prev, repeat('0', 64));
  blk := nextval('public.attendance_block_seq');
  h := public._record_hash(blk, prev, s.id, st.enrollment_no, ts);
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name, student_id, marked_at, block_no, record_hash, prev_hash)
  values (s.id, s.subject_id, s.teacher_id, st.enrollment_no, st.name, st.id, ts, blk, h, prev);
  select count(*) into total from public.sessions se join public.subjects sb on sb.id = se.subject_id where upper(sb.code) = upper(sub.code);
  select count(*) into att from public.attendance a join public.sessions se on se.id = a.session_id join public.subjects sb on sb.id = se.subject_id
    where a.student_id = st.id and upper(sb.code) = upper(sub.code);
  return jsonb_build_object('subject', sub.name, 'code', sub.code, 'marked_at', ts, 'block_no', blk,
    'record_hash', h, 'prev_hash', prev, 'percent', case when total > 0 then round(att * 100.0 / total) else 100 end);
end $$;

create or replace function public.verify_record(_block bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r record; p text; calc text;
begin
  select * into r from public.attendance where block_no = _block;
  if not found then return jsonb_build_object('valid', false, 'reason', 'Record not found'); end if;
  select record_hash into p from public.attendance where block_no < _block and record_hash is not null order by block_no desc limit 1;
  calc := public._record_hash(r.block_no, r.prev_hash, r.session_id, r.enrollment_no, r.marked_at);
  return jsonb_build_object('valid', calc = r.record_hash and r.prev_hash = coalesce(p, repeat('0',64)),
    'hash_ok', calc = r.record_hash, 'link_ok', r.prev_hash = coalesce(p, repeat('0',64)));
end $$;

create or replace function public.import_roster(_rows jsonb)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb; sid uuid; n int := 0; code text;
begin
  if not (public.has_role(auth.uid(),'coordinator') or public.has_role(auth.uid(),'dean')) then
    raise exception 'Only coordinators can upload rosters'; end if;
  for r in select * from jsonb_array_elements(_rows) loop
    if coalesce(trim(r->>'enrollment_no'),'') = '' or coalesce(trim(r->>'name'),'') = '' then continue; end if;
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
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function public.import_roster(jsonb), public.start_session(uuid, int), public.qr_state(uuid), public.check_in(uuid, text), public.ensure_staff_role() from anon;