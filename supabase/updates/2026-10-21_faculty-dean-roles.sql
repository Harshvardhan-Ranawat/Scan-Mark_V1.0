-- Run ONCE in the Supabase SQL Editor (project already has migrations 1-8).
-- Contains migrations 9 (faculty + dean roles) and 10 (dean setup code).

-- ScanMark 9 — two staff roles: faculty and dean (coordinator removed).
--   * Every staff account (faculty or dean) is approved by an existing dean.
--   * Faculty add students to their own subjects (issuing personal activation codes), issue
--     class codes and student reset codes, and decide device changes for their students.
--   * Session sign-off: faculty End (finalized) -> dean Approve (approved). Ratify is retired.
--   * The dean keeps institution-wide oversight (is_oversight() now means "is dean").

alter table public.user_roles add constraint user_roles_no_coordinator check (role <> 'coordinator') not valid;
delete from public.user_roles where role = 'coordinator';
alter table public.user_roles validate constraint user_roles_no_coordinator;

alter table public.role_requests drop constraint if exists role_requests_requested_role_check;
update public.role_requests set status = 'rejected', decided_at = now(), decided_by = user_id
  where status = 'pending' and requested_role = 'coordinator';
alter table public.role_requests add constraint role_requests_requested_role_check
  check (requested_role in ('faculty', 'dean', 'coordinator'));
alter table public.role_requests add constraint role_requests_new_roles
  check (status <> 'pending' or requested_role in ('faculty', 'dean'));

alter table public.rebind_requests drop constraint if exists rebind_requests_decided_role_check;
alter table public.rebind_requests add constraint rebind_requests_decided_role_check
  check (decided_role is null or decided_role in ('faculty', 'coordinator', 'dean'));

-- Oversight = dean.
create or replace function public.is_oversight()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.user_roles r where r.user_id = (select auth.uid()) and r.role = 'dean')
$$;

-- Faculty see device status, change requests and flags for students they teach.
create policy "faculty read devices of their students" on public.student_devices for select to authenticated
  using (public.teaches_student(student_id));
create policy "faculty read rebind requests of their students" on public.rebind_requests for select to authenticated
  using (public.teaches_student(student_id));
create policy "faculty read flags of their students" on public.device_flags for select to authenticated
  using (public.teaches_student(student_id));

-- Staff onboarding: faculty and dean are both requests that a dean decides.
create or replace function public.request_staff_access(_requested_role public.app_role)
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
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if _requested_role is null or _requested_role not in ('faculty', 'dean') then
    return private.reject('invalid_role', 'Choose faculty or dean.');
  end if;
  select au.email, au.email_confirmed_at, coalesce(au.raw_user_meta_data ->> 'full_name', '') as full_name
    into u
    from auth.users au
    where au.id = uid;
  if not found then
    raise exception 'Unknown user' using errcode = '42501';
  end if;
  if public.has_role(uid, 'student') or exists (select 1 from public.students s where s.user_id = uid) then
    return private.reject('student_account', 'Student accounts cannot request staff access.');
  end if;
  if u.email_confirmed_at is null then
    return private.reject('email_unconfirmed', 'Confirm your email address first.');
  end if;
  if public.has_role(uid, _requested_role) then
    return jsonb_build_object('ok', true, 'status', 'granted', 'role', _requested_role);
  end if;
  select s.staff_email_domains into domains from public.app_settings s where s.id;
  domain := lower(split_part(u.email, '@', 2));
  if coalesce(array_length(domains, 1), 0) > 0 and not (domain = any (domains)) then
    return private.reject('domain_not_allowed', 'Staff accounts must use an institution email address.');
  end if;
  select * into req from public.role_requests r where r.user_id = uid and r.status = 'pending';
  if found then
    return jsonb_build_object('ok', true, 'status', 'pending', 'role', req.requested_role, 'request_id', req.id);
  end if;
  begin
    insert into public.role_requests (user_id, email, full_name, requested_role)
      values (uid, u.email, left(u.full_name, 100), _requested_role)
      returning * into req;
  exception when unique_violation then
    select * into req from public.role_requests r where r.user_id = uid and r.status = 'pending';
  end;
  return jsonb_build_object('ok', true, 'status', 'pending', 'role', req.requested_role, 'request_id', req.id);
end;
$$;

-- Session sign-off: dean approves a finalised session (single step).
create or replace function public.approve_session(_session_id uuid)
returns public.sessions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not public.has_role(uid, 'dean') then
    raise exception 'Only the dean can approve sessions' using errcode = '42501';
  end if;
  return private.transition_session(_session_id, 'finalized', 'approved', uid, 'dean');
end;
$$;

drop function public.ratify_session(uuid);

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
  is_dean boolean := public.has_role(uid, 'dean');
begin
  if uid is null or not (is_dean or public.has_role(uid, 'faculty')) then
    raise exception 'Only faculty or the dean can add students' using errcode = '42501';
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
        where s.code = subj_code and lower(s.course) = lower(crs) and lower(s.semester) = lower(sem)
          and (is_dean or s.teacher_id = uid);
      if cardinality(matches) = 0 then
        errors := errors || jsonb_build_object('row', i, 'message', format(case when is_dean then 'Subject %s not found for %s semester %s' else 'Subject %s is not one of your subjects for %s semester %s' end, subj_code, crs, sem));
      elsif cardinality(matches) > 1 then
        errors := errors || jsonb_build_object('row', i, 'message', format('Subject %s is ambiguous for %s semester %s', subj_code, crs, sem));
      else
        item := jsonb_set(item, '{subjects}', (item -> 'subjects') || to_jsonb(matches[1]));
      end if;
    end loop;
    -- Faculty may only add students into their own subjects.
    if not is_dean and btrim(coalesce(r ->> 'subject_codes', '')) = '' then
      errors := errors || jsonb_build_object('row', i, 'message', 'List at least one of your subject codes');
      continue;
    end if;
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

  role_label := case when is_dean then 'dean' else 'faculty' end;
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
                         or (public.has_role(uid, 'faculty') and public.teaches_student(_student_id))) then
    raise exception 'Only the student''s faculty or the dean can issue reset codes' using errcode = '42501';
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

create or replace function public.decide_rebind(_request_id uuid, _approve boolean)
returns public.rebind_requests
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  req public.rebind_requests;
  role_label text;
  other uuid;
  st public.students;
begin
  select * into req from public.rebind_requests where id = _request_id for update;
  if not found then
    raise exception 'Request not found';
  end if;
  if uid is null or not (public.has_role(uid, 'dean')
                         or (public.has_role(uid, 'faculty') and public.teaches_student(req.student_id))) then
    raise exception 'Only the student''s faculty or the dean can decide device changes' using errcode = '42501';
  end if;
  role_label := case when public.has_role(uid, 'dean') then 'dean' else 'faculty' end;
  if req.status <> 'pending' then
    raise exception 'This request was already %', req.status;
  end if;
  select * into st from public.students where id = req.student_id for update;

  if _approve then
    select d.student_id into other from public.student_devices d where d.token_hash = req.new_token_hash and d.active;
    if other is not null and other <> req.student_id then
      raise exception 'That browser is now registered to another student; reject this request';
    end if;
    update public.student_devices set active = false, revoked_at = now() where student_id = req.student_id and active;
    insert into public.student_devices (student_id, token_hash, ua_hash, active)
      values (req.student_id, req.new_token_hash, req.new_ua_hash, true);
  end if;

  update public.rebind_requests
    set status = case when _approve then 'approved' else 'rejected' end,
        decided_by = uid, decided_role = role_label, decided_at = now()
    where id = req.id returning * into req;

  if _approve then
    perform private.append_block('device_rebound', jsonb_build_object(
      'request_id', req.id,
      'enrollment_hash', private.enrollment_hash(st.enrollment_no),
      'new_device_hash', private.sha256_hex('device:' || req.new_token_hash),
      'decided_role', role_label
    ), uid, role_label);
  end if;
  return req;
end;
$$;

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
