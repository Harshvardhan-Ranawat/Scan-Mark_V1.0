-- Run ONCE in the Supabase SQL Editor (project already has migrations 1-15).
begin;
-- ScanMark 16 — multi-course subjects (one shared session / QR across multiple courses,
-- with per-course attendance views and exports).

alter table public.subjects drop constraint if exists subjects_course_check;
alter table public.subjects add constraint subjects_course_check check (char_length(course) between 1 and 200);

alter table public.subjects add column if not exists courses text[] not null default '{}';
update public.subjects set courses = array[course] where cardinality(courses) = 0;

alter table public.subjects drop constraint if exists subjects_courses_nonempty;
alter table public.subjects add constraint subjects_courses_nonempty check (cardinality(courses) >= 1);

grant insert (courses) on public.subjects to authenticated;
grant update (courses) on public.subjects to authenticated;

drop index if exists public.subjects_code_scope_key;
create index if not exists subjects_code_sem_idx on public.subjects (code, lower(semester));

create or replace function private.normalize_subject()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  raw_item text;
  cleaned text;
  deduped text[] := '{}';
begin
  new.code := upper(btrim(new.code));
  new.name := private.clean_text(new.name);
  new.semester := private.clean_text(new.semester);
  if tg_op = 'UPDATE' and new.teacher_id is distinct from old.teacher_id then
    raise exception 'A subject cannot be moved to another teacher' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE'
     and new.courses is not distinct from old.courses
     and new.course is distinct from old.course then
    new.course := private.clean_text(new.course);
    new.courses := case when new.course is not null then array[new.course] else '{}'::text[] end;
  elsif coalesce(cardinality(new.courses), 0) > 0 then
    foreach raw_item in array new.courses loop
      cleaned := private.clean_text(raw_item);
      continue when cleaned is null;
      if not exists (select 1 from unnest(deduped) as d where lower(d) = lower(cleaned)) then
        deduped := deduped || cleaned;
      end if;
    end loop;
    new.courses := deduped;
    new.course := nullif(array_to_string(deduped, ', '), '');
  else
    new.course := private.clean_text(new.course);
    new.courses := case when new.course is not null then array[new.course] else '{}'::text[] end;
  end if;

  if coalesce(cardinality(new.courses), 0) > 0 and new.code is not null and new.semester is not null then
    if exists (
      select 1
      from public.subjects s
      cross join unnest(s.courses) as c
      where s.id is distinct from new.id
        and s.code = new.code
        and lower(s.semester) = lower(new.semester)
        and exists (select 1 from unnest(new.courses) as nc where lower(nc) = lower(c))
    ) then
      raise exception 'A subject with code % already exists for one or more selected courses and semester', new.code
        using errcode = '23505';
    end if;
  end if;

  return new;
end;
$$;

drop policy if exists "coordinators read programme subjects" on public.subjects;
create policy "coordinators read programme subjects" on public.subjects for select to authenticated
  using (exists (
    select 1 from public.coordinator_assignments a
    join public.programmes p on p.code = a.programme_code
    where a.user_id = (select auth.uid())
      and exists (select 1 from unnest(courses) as c where lower(c) = lower(p.name))
  ));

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
        where s.code = subj_code
          and lower(s.semester) = lower(sem)
          and exists (select 1 from unnest(s.courses) as c where lower(c) = lower(crs));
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

create or replace function private.import_legacy_enrollments()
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
      where s.code = upper(btrim(l.subject_code))
        and lower(s.semester) = lower(coalesce(st.semester, ''))
        and exists (select 1 from unnest(s.courses) as c where lower(c) = lower(coalesce(st.course, '')));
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

drop function if exists public.session_absentees(uuid);
create function public.session_absentees(_session_id uuid)
returns table (student_id uuid, enrollment_no text, name text, course text)
language sql
stable
security invoker
set search_path = ''
as $$
  select st.id, st.enrollment_no, st.name, st.course
  from public.session_roster r
  join public.students st on st.id = r.student_id
  where r.session_id = _session_id
    and not exists (select 1 from public.effective_attendance e where e.session_id = r.session_id and e.student_id = r.student_id)
  order by st.enrollment_no
$$;
revoke all on function public.session_absentees(uuid) from public, anon;
grant execute on function public.session_absentees(uuid) to authenticated;

create function public.session_present(_session_id uuid)
returns table (
  id uuid,
  student_id uuid,
  student_name text,
  enrollment_no text,
  student_course text,
  marked_at timestamptz,
  ledger_index bigint,
  record_hash text,
  gps_lat numeric,
  gps_lng numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  select e.id, e.student_id, e.student_name, e.enrollment_no, st.course, e.marked_at,
         e.ledger_index, e.record_hash, e.gps_lat, e.gps_lng
  from public.effective_attendance e
  left join public.students st on st.id = e.student_id
  where e.session_id = _session_id
  order by e.marked_at desc, e.block_no desc
$$;
revoke all on function public.session_present(uuid) from public, anon;
grant execute on function public.session_present(uuid) to authenticated;

drop function if exists public.session_export(uuid);
create function public.session_export(_session_id uuid)
returns table (
  attendance_id uuid,
  student_name text,
  enrollment_no text,
  student_course text,
  subject_name text,
  subject_code text,
  marked_at timestamptz,
  canonical_marked_at text,
  gps_lat numeric,
  gps_lng numeric,
  effective_status text,
  record_hash text,
  prev_hash text,
  block_no bigint,
  ledger_index bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select e.id, e.student_name, e.enrollment_no, st.course, sub.name, sub.code, e.marked_at,
         to_char(e.marked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
         e.gps_lat, e.gps_lng, e.effective_status, e.record_hash, e.prev_hash, e.block_no, e.ledger_index
  from public.effective_attendance e
  join public.subjects sub on sub.id = e.subject_id
  left join public.students st on st.id = e.student_id
  where e.session_id = _session_id
  order by e.marked_at, e.block_no
$$;
revoke all on function public.session_export(uuid) from public, anon;
grant execute on function public.session_export(uuid) to authenticated;
commit;
