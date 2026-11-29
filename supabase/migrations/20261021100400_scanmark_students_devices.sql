-- ScanMark bootstrap 5/6 — activation, subject codes, roster import, devices, student context.

-- ---------------------------------------------------------------------------
-- Teacher-issued subject codes (reusable until expiry/revocation).
-- ---------------------------------------------------------------------------
create function public.create_subject_activation_code(_subject_id uuid, _valid_hours integer default 168)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  raw text;
  row_id uuid;
  until timestamptz;
begin
  if uid is null or not public.has_role(uid, 'faculty')
     or not exists (select 1 from public.subjects s where s.id = _subject_id and s.teacher_id = uid) then
    raise exception 'Only the subject''s teacher can issue its activation code' using errcode = '42501';
  end if;
  if _valid_hours is null or _valid_hours < 1 or _valid_hours > 2160 then
    raise exception 'Validity must be between 1 hour and 90 days' using errcode = '22023';
  end if;
  raw := private.random_code(8);
  until := private.clock() + make_interval(hours => _valid_hours);
  insert into public.subject_activation_codes (subject_id, code_hash, expires_at, created_by)
    values (_subject_id, private.code_hash(raw), until, uid)
    returning id into row_id;
  return jsonb_build_object('id', row_id, 'code', substr(raw, 1, 4) || '-' || substr(raw, 5, 4), 'expires_at', until);
end;
$$;
revoke all on function public.create_subject_activation_code(uuid, integer) from public, anon;
grant execute on function public.create_subject_activation_code(uuid, integer) to authenticated;

create function public.revoke_subject_activation_code(_code_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  update public.subject_activation_codes c set revoked_at = now()
  where c.id = _code_id and c.revoked_at is null
    and exists (select 1 from public.subjects s where s.id = c.subject_id and s.teacher_id = uid);
  if not found then
    raise exception 'Code not found or already revoked' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.revoke_subject_activation_code(uuid) from public, anon;
grant execute on function public.revoke_subject_activation_code(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Activation. Two-phase because Auth user creation and PostgreSQL writes are separate
-- services: (1) precheck validates without consuming; the server then creates the Auth
-- user; (2) finalize re-validates under row locks and writes everything in one transaction.
-- ---------------------------------------------------------------------------
create function private.resolve_activation(_enrollment text, _code text, _lock boolean)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  enr text := private.normalize_enrollment(_enrollment);
  h text := private.code_hash(_code);
  st public.students;
  act public.student_activation;
  sc public.subject_activation_codes;
  t timestamptz := private.clock();
begin
  if not private.valid_enrollment(enr) then
    return private.reject('invalid_enrollment', 'Enter your enrollment number exactly as issued (3–40 letters, digits, / . _ -).');
  end if;
  if _lock then
    select * into st from public.students where enrollment_no = enr for update;
  else
    select * into st from public.students where enrollment_no = enr;
  end if;
  if _lock then
    select * into act from public.student_activation where code_hash = h and purpose = 'activate' for update;
  else
    select * into act from public.student_activation where code_hash = h and purpose = 'activate';
  end if;
  if act.id is not null then
    if st.id is null or act.student_id <> st.id then
      return private.reject('invalid_code', 'The activation code or enrollment number is not correct.');
    end if;
    if act.used_at is not null then
      return private.reject('code_used', 'This activation code has already been used.');
    end if;
    if act.revoked_at is not null then
      return private.reject('code_revoked', 'This activation code has been replaced. Ask your coordinator for the current one.');
    end if;
    if act.expires_at <= t then
      return private.reject('code_expired', 'This activation code has expired. Ask your coordinator for a new one.');
    end if;
    return jsonb_build_object('ok', true, 'kind', 'roster', 'student_id', st.id, 'activation_id', act.id, 'enrollment_no', enr);
  end if;

  if _lock then
    select * into sc from public.subject_activation_codes where code_hash = h for share;
  else
    select * into sc from public.subject_activation_codes where code_hash = h;
  end if;
  if sc.id is not null then
    if sc.revoked_at is not null then
      return private.reject('code_revoked', 'This class code has been revoked. Ask your teacher for the current one.');
    end if;
    if sc.expires_at <= t then
      return private.reject('code_expired', 'This class code has expired. Ask your teacher for a new one.');
    end if;
    -- Activation status is only revealed to someone holding a valid code.
    if st.id is not null and st.user_id is not null then
      return private.reject('already_activated', 'This enrollment number is already activated. Sign in instead.');
    end if;
    -- A roster-imported student must use the personal code issued for that enrollment, so a
    -- shared class code cannot be used to claim someone else's roster entry.
    if st.id is not null and exists (
      select 1 from public.student_activation a
      where a.student_id = st.id and a.purpose = 'activate' and a.used_at is null and a.revoked_at is null and a.expires_at > t
    ) then
      return private.reject('roster_code_required', 'Your coordinator issued you a personal activation code. Use that code instead.');
    end if;
    return jsonb_build_object('ok', true, 'kind', 'subject', 'student_id', st.id, 'subject_code_id', sc.id,
                              'subject_ref', sc.subject_id, 'enrollment_no', enr);
  end if;

  return private.reject('invalid_code', 'The activation code or enrollment number is not correct.');
end;
$$;

create function public.activation_precheck(_enrollment text, _code text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select private.resolve_activation(_enrollment, _code, false) - 'activation_id' - 'subject_code_id'
$$;
revoke all on function public.activation_precheck(text, text) from public, anon, authenticated;
grant execute on function public.activation_precheck(text, text) to service_role;

create function public.activation_finalize(
  _user_id uuid,
  _enrollment text,
  _code text,
  _name text,
  _course text,
  _semester text,
  _device_hash text,
  _ua_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  enr text := private.normalize_enrollment(_enrollment);
  res jsonb;
  st public.students;
  other uuid;
  nm text := private.clean_text(_name);
  crs text := private.clean_text(_course);
  sem text := private.clean_text(_semester);
begin
  if _user_id is null or not exists (select 1 from auth.users u where u.id = _user_id) then
    return private.reject('invalid_request', 'Account was not created.');
  end if;
  -- Idempotent retry: this Auth user already finished activating this enrollment.
  select * into st from public.students where user_id = _user_id;
  if found then
    if st.enrollment_no = enr then
      return jsonb_build_object('ok', true, 'student_id', st.id, 'retry', true);
    end if;
    return private.reject('account_in_use', 'This account is already linked to another enrollment.');
  end if;
  if exists (select 1 from public.user_roles r where r.user_id = _user_id) then
    return private.reject('account_in_use', 'Staff accounts cannot be activated as students.');
  end if;
  if nm is null or char_length(nm) < 2 or char_length(nm) > 100 then
    return private.reject('invalid_name', 'Enter your full name (2–100 characters).');
  end if;
  if crs is null or char_length(crs) > 80 or sem is null or char_length(sem) > 20 then
    return private.reject('invalid_profile', 'Enter your course/stream and semester.');
  end if;
  if _device_hash is null or _device_hash !~ '^[0-9a-f]{64}$' or (_ua_hash is not null and _ua_hash !~ '^[0-9a-f]{64}$') then
    return private.reject('invalid_request', 'Missing device token.');
  end if;

  res := private.resolve_activation(enr, _code, true);
  if not (res ->> 'ok')::boolean then
    return res;
  end if;

  select d.student_id into other from public.student_devices d where d.token_hash = _device_hash and d.active;
  if other is not null then
    perform private.flag(other, null, 'shared_device', 'Another enrollment tried to activate on this student''s approved browser.');
    return private.reject('device_in_use', 'This browser is already registered to another student. Use your own phone or browser.');
  end if;

  if res ->> 'kind' = 'roster' then
    -- Roster details from the coordinator are authoritative; fill only what is missing.
    update public.students set
      user_id = _user_id,
      activated_at = now(),
      course = coalesce(course, crs),
      semester = coalesce(semester, sem)
    where id = (res ->> 'student_id')::uuid
    returning * into st;
    update public.student_activation set used_at = now() where id = (res ->> 'activation_id')::uuid;
  else
    if res ->> 'student_id' is not null then
      update public.students set user_id = _user_id, activated_at = now(), name = nm,
             course = coalesce(course, crs), semester = coalesce(semester, sem)
      where id = (res ->> 'student_id')::uuid
      returning * into st;
    else
      insert into public.students (enrollment_no, name, course, semester, user_id, activated_at)
        values (enr, nm, crs, sem, _user_id, now())
        returning * into st;
    end if;
    insert into public.student_subjects (student_id, subject_id, enrolled_via)
      values (st.id, (res ->> 'subject_ref')::uuid, 'teacher_code')
      on conflict do nothing;
  end if;

  insert into public.user_roles (user_id, role) values (_user_id, 'student') on conflict (user_id, role) do nothing;
  insert into public.student_devices (student_id, token_hash, ua_hash, active) values (st.id, _device_hash, _ua_hash, true);

  return jsonb_build_object('ok', true, 'student_id', st.id, 'retry', false);
end;
$$;
revoke all on function public.activation_finalize(uuid, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.activation_finalize(uuid, text, text, text, text, text, text, text) to service_role;

-- Compensation: true when an Auth user created during a failed activation may be deleted
-- (it owns no roles and no student record).
create function public.activation_orphan(_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.students s where s.user_id = _user_id)
     and not exists (select 1 from public.user_roles r where r.user_id = _user_id)
$$;
revoke all on function public.activation_orphan(uuid) from public, anon, authenticated;
grant execute on function public.activation_orphan(uuid) to service_role;

-- Activated student joins another subject with that subject's teacher code.
create function public.join_subject_with_code(_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  sid uuid := public.my_student_id();
  sc public.subject_activation_codes;
  sub public.subjects;
begin
  if sid is null then
    raise exception 'Only activated students can join subjects' using errcode = '42501';
  end if;
  if not private.rate_limit_hit('join:' || uid::text, 10, 600) then
    return private.reject('rate_limited', 'Too many attempts. Wait a few minutes and try again.');
  end if;
  select * into sc from public.subject_activation_codes where code_hash = private.code_hash(_code);
  if not found or sc.revoked_at is not null or sc.expires_at <= private.clock() then
    return private.reject('invalid_code', 'This class code is not valid or has expired.');
  end if;
  insert into public.student_subjects (student_id, subject_id, enrolled_via) values (sid, sc.subject_id, 'teacher_code')
    on conflict do nothing;
  select * into sub from public.subjects where id = sc.subject_id;
  return jsonb_build_object('ok', true, 'subject_id', sub.id, 'subject_name', sub.name, 'subject_code', sub.code);
end;
$$;
revoke all on function public.join_subject_with_code(text) from public, anon;
grant execute on function public.join_subject_with_code(text) to authenticated;

-- Profile completion: a student may fill missing course/semester once; no other edits.
create function public.update_my_profile(_course text, _semester text)
returns public.students
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  st public.students;
  crs text := private.clean_text(_course);
  sem text := private.clean_text(_semester);
begin
  select * into st from public.students where user_id = auth.uid() for update;
  if not found then
    raise exception 'No student record for this account' using errcode = '42501';
  end if;
  if (crs is not null and char_length(crs) > 80) or (sem is not null and char_length(sem) > 20) then
    raise exception 'Course or semester is too long' using errcode = '22023';
  end if;
  update public.students set course = coalesce(course, crs), semester = coalesce(semester, sem)
    where id = st.id returning * into st;
  return st;
end;
$$;
revoke all on function public.update_my_profile(text, text) from public, anon;
grant execute on function public.update_my_profile(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Student sign-in helpers (server-only). Students sign in with enrollment + password; the
-- server maps enrollment -> Auth user so no deliverable email is pretended.
-- ---------------------------------------------------------------------------
create function public.student_login_user(_enrollment text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.user_id from public.students s where s.enrollment_no = private.normalize_enrollment(_enrollment)
$$;
revoke all on function public.student_login_user(text) from public, anon, authenticated;
grant execute on function public.student_login_user(text) to service_role;

-- An approved browser may pre-fill the sign-in form; it never creates a session.
create function public.device_hint(_device_hash text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.enrollment_no
  from public.student_devices d
  join public.students s on s.id = d.student_id
  where d.token_hash = _device_hash and d.active and s.user_id is not null
$$;
revoke all on function public.device_hint(text) from public, anon, authenticated;
grant execute on function public.device_hint(text) to service_role;

-- Coordinator-issued single-use password reset code for an activated student.
create function public.issue_student_reset_code(_student_id uuid)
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
  if uid is null or not public.is_oversight() then
    raise exception 'Only coordinators or deans can issue reset codes' using errcode = '42501';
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
revoke all on function public.issue_student_reset_code(uuid) from public, anon;
grant execute on function public.issue_student_reset_code(uuid) to authenticated;

-- Server-only: validates and consumes a reset code (single use) and returns the Auth user.
create function public.consume_student_reset_code(_enrollment text, _code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  st public.students;
  act public.student_activation;
begin
  select * into st from public.students where enrollment_no = private.normalize_enrollment(_enrollment);
  select * into act from public.student_activation
    where code_hash = private.code_hash(_code) and purpose = 'reset' for update;
  if st.id is null or act.id is null or act.student_id <> st.id or st.user_id is null
     or act.used_at is not null or act.revoked_at is not null or act.expires_at <= private.clock() then
    return private.reject('invalid_code', 'The reset code or enrollment number is not correct, or the code has expired.');
  end if;
  update public.student_activation set used_at = now() where id = act.id;
  return jsonb_build_object('ok', true, 'user_id', st.user_id);
end;
$$;
revoke all on function public.consume_student_reset_code(text, text) from public, anon, authenticated;
grant execute on function public.consume_student_reset_code(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Roster import (coordinator/dean). All rows validate first; any error => nothing written.
-- Plain activation codes are returned exactly once, for the protected export.
-- ---------------------------------------------------------------------------
create function public.import_roster(_rows jsonb)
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
begin
  if uid is null or not public.is_oversight() then
    raise exception 'Only coordinators or deans can import rosters' using errcode = '42501';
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

  role_label := private.staff_signer_role(uid, 'coordinator');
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
revoke all on function public.import_roster(jsonb) from public, anon;
grant execute on function public.import_roster(jsonb) to authenticated;

-- Optional legacy migration: enrolments that the old app stored by subject_code. Load the old
-- rows into this staging table, then call private.import_legacy_enrollments(); only
-- unambiguous (code, course, semester) matches are imported, the rest are reported.
create table private.legacy_student_subjects (
  enrollment_no text not null,
  subject_code text not null,
  imported boolean not null default false,
  problem text
);

create function private.import_legacy_enrollments()
returns table (imported integer, problems integer)
language plpgsql
volatile
set search_path = ''
as $$
declare
  l record;
  st public.students;
  ids uuid[];
  ok integer := 0;
  bad integer := 0;
begin
  for l in select ctid, * from private.legacy_student_subjects where not imported loop
    select * into st from public.students where enrollment_no = private.normalize_enrollment(l.enrollment_no);
    if st.id is null then
      update private.legacy_student_subjects set problem = 'student not found' where ctid = l.ctid;
      bad := bad + 1;
      continue;
    end if;
    select coalesce(array_agg(s.id), '{}') into ids from public.subjects s
      where s.code = upper(btrim(l.subject_code)) and lower(s.course) = lower(coalesce(st.course, '')) and lower(s.semester) = lower(coalesce(st.semester, ''));
    if cardinality(ids) <> 1 then
      update private.legacy_student_subjects set problem = case when cardinality(ids) = 0 then 'no matching subject' else 'ambiguous subject' end
        where ctid = l.ctid;
      bad := bad + 1;
      continue;
    end if;
    insert into public.student_subjects (student_id, subject_id, enrolled_via) values (st.id, ids[1], 'legacy_import') on conflict do nothing;
    update private.legacy_student_subjects set imported = true, problem = null where ctid = l.ctid;
    ok := ok + 1;
  end loop;
  return query select ok, bad;
end;
$$;
revoke all on function private.import_legacy_enrollments() from public;

-- ---------------------------------------------------------------------------
-- Device change
-- ---------------------------------------------------------------------------
create function public.request_rebind(_user_id uuid, _new_token_hash text, _new_ua_hash text, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  st public.students;
  reason text := private.clean_text(_reason);
  other uuid;
  req_id uuid;
  recent integer;
begin
  select * into st from public.students where user_id = _user_id for update;
  if not found then
    return private.reject('not_student', 'Only activated students can request a device change.');
  end if;
  if reason is null or char_length(reason) < 3 or char_length(reason) > 500 then
    return private.reject('invalid_reason', 'Give a reason between 3 and 500 characters.');
  end if;
  if _new_token_hash is null or _new_token_hash !~ '^[0-9a-f]{64}$' or (_new_ua_hash is not null and _new_ua_hash !~ '^[0-9a-f]{64}$') then
    return private.reject('invalid_request', 'Missing device token.');
  end if;
  if exists (select 1 from public.rebind_requests r where r.student_id = st.id and r.status = 'pending') then
    return private.reject('pending_exists', 'You already have a device change request waiting for approval.');
  end if;
  select d.student_id into other from public.student_devices d where d.token_hash = _new_token_hash and d.active;
  if other = st.id then
    return private.reject('already_approved', 'This device is already approved for your account.');
  end if;
  if other is not null then
    perform private.flag(st.id, null, 'shared_device', 'Requested a device change to a browser approved for another student.');
    perform private.flag(other, null, 'shared_device', 'Another student requested to bind this student''s approved browser.');
    return private.reject('device_in_use', 'This browser is registered to another student.');
  end if;

  -- The previous device stops working immediately; check-in resumes after approval.
  update public.student_devices set active = false, revoked_at = now() where student_id = st.id and active;
  insert into public.rebind_requests (student_id, reason, new_token_hash, new_ua_hash)
    values (st.id, reason, _new_token_hash, _new_ua_hash) returning id into req_id;

  if exists (
    select 1 from public.sessions s
    join public.student_subjects ss on ss.subject_id = s.subject_id and ss.student_id = st.id
    where s.started_at between private.clock() - interval '30 minutes' and private.clock() + interval '30 minutes'
  ) then
    perform private.flag(st.id, null, 'rebind_near_session', 'Device change requested within 30 minutes of an enrolled session start.');
  end if;
  select count(*) into recent from public.rebind_requests r where r.student_id = st.id and r.created_at > private.clock() - interval '6 months';
  if recent > 2 then
    perform private.flag(st.id, null, 'frequent_rebind', format('%s device change requests in the last six months.', recent));
  end if;

  return jsonb_build_object('ok', true, 'request_id', req_id, 'status', 'pending');
end;
$$;
revoke all on function public.request_rebind(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.request_rebind(uuid, text, text, text) to service_role;

create function public.decide_rebind(_request_id uuid, _approve boolean)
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
  if uid is null or not public.is_oversight() then
    raise exception 'Only coordinators or deans can decide device changes' using errcode = '42501';
  end if;
  role_label := private.staff_signer_role(uid, 'coordinator');
  select * into req from public.rebind_requests where id = _request_id for update;
  if not found then
    raise exception 'Request not found';
  end if;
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
revoke all on function public.decide_rebind(uuid, boolean) from public, anon;
grant execute on function public.decide_rebind(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- What the scan page needs to know about the signed-in student (caller-scoped).
-- ---------------------------------------------------------------------------
create function public.my_student_context(_device_hash text, _session_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  st public.students;
  dev_ok boolean;
  has_active boolean;
  req record;
  s public.sessions;
  att_id uuid;
begin
  select * into st from public.students where user_id = auth.uid();
  if not found then
    return jsonb_build_object('is_student', false, 'is_staff', public.has_role(auth.uid(), 'faculty')
      or public.has_role(auth.uid(), 'coordinator') or public.has_role(auth.uid(), 'dean'));
  end if;
  select exists (select 1 from public.student_devices d where d.student_id = st.id and d.active and d.token_hash = _device_hash) into dev_ok;
  select exists (select 1 from public.student_devices d where d.student_id = st.id and d.active) into has_active;
  select r.status, r.created_at, r.decided_at, (r.new_token_hash = _device_hash) as this_device into req
    from public.rebind_requests r where r.student_id = st.id order by r.created_at desc limit 1;
  if _session_id is not null then
    select * into s from public.sessions where id = _session_id;
    select a.id into att_id from public.attendance a where a.session_id = _session_id and a.student_id = st.id;
  end if;
  return jsonb_build_object(
    'is_student', true,
    'student', jsonb_build_object('id', st.id, 'name', st.name, 'enrollment_no', st.enrollment_no,
                                  'course', st.course, 'semester', st.semester),
    'missing_fields', to_jsonb(array_remove(array[case when st.course is null then 'course' end,
                                                  case when st.semester is null then 'semester' end], null)),
    'device_status', case when dev_ok then 'approved'
                          when req.status = 'pending' and req.this_device then 'pending'
                          when req.status = 'pending' then 'pending_other_device'
                          when has_active then 'other_device_approved'
                          else 'none' end,
    'last_request', case when req.status is null then null
                         else jsonb_build_object('status', req.status, 'created_at', req.created_at, 'decided_at', req.decided_at) end,
    'enrolled', case when s.id is null then null
                     else exists (select 1 from public.student_subjects ss where ss.student_id = st.id and ss.subject_id = s.subject_id) end,
    'receipt', case when att_id is null then null else private.receipt(att_id) end
  );
end;
$$;
revoke all on function public.my_student_context(text, uuid) from public, anon;
grant execute on function public.my_student_context(text, uuid) to authenticated;

-- Student home: per-subject attendance statistics.
create function public.my_subject_stats()
returns table (subject_id uuid, subject_name text, subject_code text, stats jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select sub.id, sub.name, sub.code, private.subject_stats(ss.student_id, sub.id)
  from public.student_subjects ss
  join public.subjects sub on sub.id = ss.subject_id
  where ss.student_id = public.my_student_id()
  order by sub.code
$$;
revoke all on function public.my_subject_stats() from public, anon;
grant execute on function public.my_subject_stats() to authenticated;
