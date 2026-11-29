-- Run ONCE in the Supabase SQL Editor (project already has migrations 1-10).
-- Migration 11: programme coordinators (one per programme).

-- ScanMark 11 — programme coordinators.
--   * Three programmes; exactly one coordinator per programme (enforced by a unique key).
--   * A coordinator has every faculty capability (approval grants coordinator + faculty) and is
--     the ONLY role that registers students, and only into their own programme.
--   * Coordinator sign-up names the programme; a programme that already has a coordinator (or a
--     pending coordinator request) cannot be claimed. The dean approves coordinator requests.

create table public.programmes (
  code text primary key check (code ~ '^[A-Z]{2,10}$'),
  name text not null unique,
  sort_order integer not null default 0
);
revoke all on public.programmes from anon, authenticated;
grant select on public.programmes to authenticated, service_role;
alter table public.programmes enable row level security;
create policy "signed-in users read programmes" on public.programmes for select to authenticated using (true);

insert into public.programmes (code, name, sort_order) values
  ('DFIS', 'Msc DFIS', 1),
  ('CS', 'Msc CS', 2),
  ('AIDS', 'M.Tech AIDS', 3);

-- Canonicalise free-text courses already in the database to the programme names.
create function private.programme_for(_course text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when _course is null then null
    when lower(regexp_replace(_course, '[^a-zA-Z]', '', 'g')) in ('dfis', 'mscdfis') then 'Msc DFIS'
    when lower(regexp_replace(_course, '[^a-zA-Z]', '', 'g')) in ('cs', 'msccs', 'cybersecurity', 'msccybersecurity') then 'Msc CS'
    when lower(regexp_replace(_course, '[^a-zA-Z]', '', 'g')) in ('aids', 'mtechaids') then 'M.Tech AIDS'
    else null
  end
$$;
update public.subjects set course = private.programme_for(course)
  where private.programme_for(course) is not null and course <> private.programme_for(course);
update public.students set course = private.programme_for(course)
  where private.programme_for(course) is not null and course <> private.programme_for(course);

create table public.coordinator_assignments (
  programme_code text primary key references public.programmes (code),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  assigned_by uuid,
  assigned_at timestamptz not null default now()
);
revoke all on public.coordinator_assignments from anon, authenticated;
grant select on public.coordinator_assignments to authenticated, service_role;
alter table public.coordinator_assignments enable row level security;
create policy "coordinators read own assignment" on public.coordinator_assignments for select to authenticated
  using (user_id = (select auth.uid()));
create policy "dean reads assignments" on public.coordinator_assignments for select to authenticated
  using (public.is_oversight());

-- The coordinator role exists again; remove migration 9's ban and allow coordinator requests.
alter table public.user_roles drop constraint if exists user_roles_no_coordinator;
alter table public.role_requests drop constraint if exists role_requests_new_roles;
alter table public.role_requests add column programme_code text references public.programmes (code);
alter table public.role_requests add constraint role_requests_pending_roles
  check (status <> 'pending' or requested_role in ('faculty', 'coordinator', 'dean'));
alter table public.role_requests add constraint role_requests_coordinator_programme
  check (status <> 'pending' or (requested_role = 'coordinator') = (programme_code is not null));
create unique index role_requests_one_pending_per_programme on public.role_requests (programme_code)
  where status = 'pending' and requested_role = 'coordinator';

-- Caller coordinates the programme this student is registered in.
create function public.coordinates_student(_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.students s
    join public.programmes p on lower(p.name) = lower(s.course)
    join public.coordinator_assignments a on a.programme_code = p.code
    where s.id = _student_id and a.user_id = (select auth.uid())
  )
$$;
revoke all on function public.coordinates_student(uuid) from public, anon;
grant execute on function public.coordinates_student(uuid) to authenticated, service_role;

-- Coordinators see the students, devices, requests and flags of their programme.
create policy "coordinators read programme students" on public.students for select to authenticated
  using (public.coordinates_student(id));
create policy "coordinators read programme enrolments" on public.student_subjects for select to authenticated
  using (public.coordinates_student(student_id));
create policy "coordinators read programme devices" on public.student_devices for select to authenticated
  using (public.coordinates_student(student_id));
create policy "coordinators read programme rebind requests" on public.rebind_requests for select to authenticated
  using (public.coordinates_student(student_id));
create policy "coordinators read programme flags" on public.device_flags for select to authenticated
  using (public.coordinates_student(student_id));
create policy "coordinators read programme subjects" on public.subjects for select to authenticated
  using (exists (
    select 1 from public.coordinator_assignments a join public.programmes p on p.code = a.programme_code
    where a.user_id = (select auth.uid()) and lower(p.name) = lower(course)
  ));

-- Availability check used by the sign-up / sign-in server function (no personal data).
create function public.coordinator_programme_status(_programme_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'exists', exists (select 1 from public.programmes p where p.code = _programme_code),
    'name', (select p.name from public.programmes p where p.code = _programme_code),
    'assigned_to', (select a.user_id from public.coordinator_assignments a where a.programme_code = _programme_code),
    'pending_for', (select r.user_id from public.role_requests r
                    where r.programme_code = _programme_code and r.status = 'pending' and r.requested_role = 'coordinator')
  )
$$;
revoke all on function public.coordinator_programme_status(text) from public, anon, authenticated;
grant execute on function public.coordinator_programme_status(text) to service_role;

drop function public.request_staff_access(public.app_role);
create function public.request_staff_access(_requested_role public.app_role, _programme_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  u record;
  domains text[];
  domain text;
  req public.role_requests;
  prog public.programmes;
  holder uuid;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if _requested_role is null or _requested_role not in ('faculty', 'coordinator', 'dean') then
    return private.reject('invalid_role', 'Choose faculty, programme coordinator or dean.');
  end if;
  select au.email, au.email_confirmed_at, coalesce(au.raw_user_meta_data ->> 'full_name', '') as full_name
    into u from auth.users au where au.id = uid;
  if not found then
    raise exception 'Unknown user' using errcode = '42501';
  end if;
  if public.has_role(uid, 'student') or exists (select 1 from public.students s where s.user_id = uid) then
    return private.reject('student_account', 'Student accounts cannot request staff access.');
  end if;
  if u.email_confirmed_at is null then
    return private.reject('email_unconfirmed', 'Confirm your email address first.');
  end if;

  if _requested_role = 'coordinator' then
    select * into prog from public.programmes p where p.code = _programme_code;
    if not found then
      return private.reject('invalid_programme', 'Choose your programme.');
    end if;
    select a.user_id into holder from public.coordinator_assignments a where a.programme_code = prog.code;
    if holder = uid then
      return jsonb_build_object('ok', true, 'status', 'granted', 'role', 'coordinator', 'programme', prog.name);
    end if;
    if holder is not null then
      return private.reject('programme_taken', format('Programme coordinator for %s is already assigned.', prog.name));
    end if;
    if exists (select 1 from public.coordinator_assignments a where a.user_id = uid) then
      return private.reject('already_coordinator', 'This account already coordinates another programme.');
    end if;
    if exists (select 1 from public.role_requests r where r.programme_code = prog.code and r.status = 'pending'
               and r.requested_role = 'coordinator' and r.user_id <> uid) then
      return private.reject('programme_taken', format('Programme coordinator for %s is already assigned.', prog.name));
    end if;
  elsif public.has_role(uid, _requested_role) then
    return jsonb_build_object('ok', true, 'status', 'granted', 'role', _requested_role);
  end if;

  select s.staff_email_domains into domains from public.app_settings s where s.id;
  domain := lower(split_part(u.email, '@', 2));
  if coalesce(array_length(domains, 1), 0) > 0 and not (domain = any (domains)) then
    return private.reject('domain_not_allowed', 'Staff accounts must use an institution email address.');
  end if;

  select * into req from public.role_requests r where r.user_id = uid and r.status = 'pending';
  if found then
    return jsonb_build_object('ok', true, 'status', 'pending', 'role', req.requested_role,
                              'programme', (select p.name from public.programmes p where p.code = req.programme_code),
                              'request_id', req.id);
  end if;
  begin
    insert into public.role_requests (user_id, email, full_name, requested_role, programme_code)
      values (uid, u.email, left(u.full_name, 100), _requested_role,
              case when _requested_role = 'coordinator' then prog.code end)
      returning * into req;
  exception when unique_violation then
    if _requested_role = 'coordinator' then
      return private.reject('programme_taken', format('Programme coordinator for %s is already assigned.', prog.name));
    end if;
    select * into req from public.role_requests r where r.user_id = uid and r.status = 'pending';
  end;
  return jsonb_build_object('ok', true, 'status', 'pending', 'role', req.requested_role,
                            'programme', prog.name, 'request_id', req.id);
end;
$$;
revoke all on function public.request_staff_access(public.app_role, text) from public, anon;
grant execute on function public.request_staff_access(public.app_role, text) to authenticated;

create or replace function public.decide_role_request(_request_id uuid, _approve boolean)
returns public.role_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  req public.role_requests;
  prog_name text;
begin
  if uid is null or not public.has_role(uid, 'dean') then
    raise exception 'Only a dean can decide role requests' using errcode = '42501';
  end if;
  select * into req from public.role_requests r where r.id = _request_id for update;
  if not found then
    raise exception 'Role request not found';
  end if;
  if req.status <> 'pending' then
    raise exception 'This request was already %', req.status;
  end if;
  if req.user_id = uid then
    raise exception 'You cannot decide your own request' using errcode = '42501';
  end if;
  if _approve then
    if req.requested_role = 'coordinator' then
      select p.name into prog_name from public.programmes p where p.code = req.programme_code;
      begin
        insert into public.coordinator_assignments (programme_code, user_id, assigned_by)
          values (req.programme_code, req.user_id, uid);
      exception when unique_violation then
        raise exception 'Programme coordinator for % is already assigned.', prog_name;
      end;
      -- A coordinator has every faculty capability.
      insert into public.user_roles (user_id, role, granted_by) values (req.user_id, 'faculty', uid)
        on conflict (user_id, role) do nothing;
    end if;
    insert into public.user_roles (user_id, role, granted_by) values (req.user_id, req.requested_role, uid)
      on conflict (user_id, role) do nothing;
  end if;
  update public.role_requests
    set status = case when _approve then 'approved' else 'rejected' end, decided_by = uid, decided_at = now()
    where id = req.id
    returning * into req;
  return req;
end;
$$;

create or replace function public.import_roster(_rows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  r jsonb;
  i integer := 0;
  errors jsonb := '[]'::jsonb;
  enr text;
  nm text;
  crs text;
  sem text;
  subj_code text;
  matches uuid[];
  plan jsonb := '[]'::jsonb;
  item jsonb;
  st public.students;
  raw text;
  codes jsonb := '[]'::jsonb;
  created integer := 0;
  enrolled integer := 0;
  subject_ids uuid[] := '{}';
  seen text[] := '{}';
  sid uuid;
  role_label text;
  prog public.programmes;
begin
  -- Student registration belongs to the programme coordinator, for their own programme only.
  select p.* into prog from public.coordinator_assignments a
    join public.programmes p on p.code = a.programme_code
    where a.user_id = uid;
  if uid is null or prog.code is null or not public.has_role(uid, 'coordinator') then
    raise exception 'Only the programme coordinator can register students' using errcode = '42501';
  end if;
  if jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then
    return private.reject('empty', 'The roster has no rows.');
  end if;
  if jsonb_array_length(_rows) > 5000 then
    return private.reject('too_large', 'Import at most 5000 rows at a time.');
  end if;

  for r in select * from jsonb_array_elements(_rows) loop
    i := i + 1;
    enr := private.normalize_enrollment(r ->> 'enrollment_no');
    nm := private.clean_text(r ->> 'name');
    crs := private.clean_text(r ->> 'course');
    -- Students are always registered into the coordinator's own programme.
    if crs is not null and lower(crs) <> lower(prog.name) and lower(crs) <> lower(prog.code) then
      errors := errors || jsonb_build_object('row', i, 'message',
        format('Course must be %s (your programme)', prog.name));
      continue;
    end if;
    crs := prog.name;
    sem := private.clean_text(r ->> 'semester');
    if not private.valid_enrollment(enr) then
      errors := errors || jsonb_build_object('row', i, 'message', 'Invalid enrollment number');
      continue;
    end if;
    if enr = any (seen) then
      errors := errors || jsonb_build_object('row', i, 'message', 'Duplicate enrollment number in file: ' || enr);
      continue;
    end if;
    seen := seen || enr;
    if nm is null or char_length(nm) < 2 or char_length(nm) > 100 then
      errors := errors || jsonb_build_object('row', i, 'message', 'Name must be 2–100 characters');
      continue;
    end if;
    if crs is null or sem is null or char_length(crs) > 80 or char_length(sem) > 20 then
      errors := errors || jsonb_build_object('row', i, 'message', 'Course and semester are required');
      continue;
    end if;
    item := jsonb_build_object('row', i, 'enrollment_no', enr, 'name', nm, 'course', crs, 'semester', sem, 'subjects', '[]'::jsonb);
    foreach subj_code in array string_to_array(coalesce(r ->> 'subject_codes', ''), ';') loop
      subj_code := upper(btrim(subj_code));
      continue when subj_code = '';
      select coalesce(array_agg(s.id), '{}') into matches from public.subjects s
        where s.code = subj_code and lower(s.course) = lower(crs) and lower(s.semester) = lower(sem);
      if cardinality(matches) = 0 then
        errors := errors || jsonb_build_object('row', i, 'message', format('Subject %s not found for %s semester %s', subj_code, crs, sem));
      elsif cardinality(matches) > 1 then
        errors := errors || jsonb_build_object('row', i, 'message', format('Subject %s is ambiguous for %s semester %s', subj_code, crs, sem));
      else
        item := jsonb_set(item, '{subjects}', (item -> 'subjects') || to_jsonb(matches[1]));
      end if;
    end loop;
    plan := plan || item;
  end loop;

  if jsonb_array_length(errors) > 0 then
    return jsonb_build_object('ok', false, 'code', 'invalid_rows', 'message', 'Fix the listed rows and upload again. Nothing was imported.', 'errors', errors);
  end if;

  for item in select * from jsonb_array_elements(plan) loop
    select * into st from public.students where enrollment_no = item ->> 'enrollment_no' for update;
    if not found then
      insert into public.students (enrollment_no, name, course, semester)
        values (item ->> 'enrollment_no', item ->> 'name', item ->> 'course', item ->> 'semester')
        returning * into st;
      created := created + 1;
    elsif st.user_id is null then
      update public.students set name = item ->> 'name', course = item ->> 'course', semester = item ->> 'semester'
        where id = st.id returning * into st;
    end if;
    if st.user_id is null then
      update public.student_activation set revoked_at = now()
        where student_id = st.id and purpose = 'activate' and used_at is null and revoked_at is null;
      raw := private.random_code(10);
      insert into public.student_activation (student_id, purpose, code_hash, expires_at, created_by)
        values (st.id, 'activate', private.code_hash(raw), private.clock() + interval '30 days', uid);
      codes := codes || jsonb_build_object('enrollment_no', st.enrollment_no, 'name', st.name,
                                           'code', substr(raw, 1, 5) || '-' || substr(raw, 6, 5));
    end if;
    for sid in select (x #>> '{}')::uuid from jsonb_array_elements(item -> 'subjects') x loop
      insert into public.student_subjects (student_id, subject_id, enrolled_via) values (st.id, sid, 'roster')
        on conflict do nothing;
      if found then
        enrolled := enrolled + 1;
      end if;
      if not sid = any (subject_ids) then
        subject_ids := subject_ids || sid;
      end if;
    end loop;
  end loop;

  role_label := 'coordinator';
  perform private.append_block('roster_enrolled', jsonb_build_object(
    'rows', jsonb_array_length(plan),
    'students_created', created,
    'enrolments_added', enrolled,
    'subject_ids', (select coalesce(jsonb_agg(x order by x), '[]'::jsonb) from unnest(subject_ids) x),
    'roster_hash', private.sha256_hex(private.canonical_json(
      (select jsonb_agg(p - 'row' order by p ->> 'enrollment_no') from jsonb_array_elements(plan) p)))
  ), uid, role_label);

  return jsonb_build_object('ok', true, 'rows', jsonb_array_length(plan), 'students_created', created,
                            'enrolments_added', enrolled, 'codes', codes);
end;
$$;

create or replace function public.issue_student_reset_code(_student_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  raw text := private.random_code(10);
  until timestamptz := private.clock() + interval '48 hours';
  st public.students;
begin
  if uid is null or not (public.has_role(uid, 'dean')
                         or (public.has_role(uid, 'faculty') and public.teaches_student(_student_id))
                         or public.coordinates_student(_student_id)) then
    raise exception 'Only the student''s faculty, programme coordinator or the dean can issue reset codes' using errcode = '42501';
  end if;
  select * into st from public.students where id = _student_id for update;
  if not found or st.user_id is null then
    raise exception 'Student is not activated yet';
  end if;
  update public.student_activation set revoked_at = now()
    where student_id = st.id and purpose = 'reset' and used_at is null and revoked_at is null;
  insert into public.student_activation (student_id, purpose, code_hash, expires_at, created_by)
    values (st.id, 'reset', private.code_hash(raw), until, uid);
  return jsonb_build_object('enrollment_no', st.enrollment_no, 'name', st.name,
                            'code', substr(raw, 1, 5) || '-' || substr(raw, 6, 5), 'expires_at', until);
end;
$$;

-- Keep the privilege model: the server key only reads tables; writes go through functions.
revoke insert, update, delete, truncate, references, trigger
  on public.programmes, public.coordinator_assignments from service_role;
