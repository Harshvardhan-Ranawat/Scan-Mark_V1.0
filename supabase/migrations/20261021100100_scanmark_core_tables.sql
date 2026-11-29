-- ScanMark bootstrap 2/6 — subjects, sessions, students, enrolment, activation codes, devices.

-- ---------------------------------------------------------------------------
-- Subjects. A subject code is unique per (code, course, semester) across the institution;
-- use distinct codes for parallel sections (e.g. CS101-A). All enrolment and percentage
-- logic keys on subject_id, never on the code.
-- ---------------------------------------------------------------------------
create table public.subjects (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null,
  name text not null check (char_length(name) between 1 and 120),
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9._/-]{0,29}$'),
  course text not null check (char_length(course) between 1 and 80),
  semester text not null check (char_length(semester) between 1 and 20),
  created_at timestamptz not null default now()
);
create unique index subjects_code_scope_key on public.subjects (code, lower(course), lower(semester));
create index subjects_teacher_idx on public.subjects (teacher_id);

create function private.normalize_subject()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.code := upper(btrim(new.code));
  new.name := private.clean_text(new.name);
  new.course := private.clean_text(new.course);
  new.semester := private.clean_text(new.semester);
  if tg_op = 'UPDATE' and new.teacher_id is distinct from old.teacher_id then
    raise exception 'A subject cannot be moved to another teacher' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger subjects_normalize before insert or update on public.subjects
  for each row execute function private.normalize_subject();

revoke all on public.subjects from anon, authenticated;
grant select on public.subjects to authenticated, service_role;
grant insert (teacher_id, name, code, course, semester) on public.subjects to authenticated;
grant update (name, code, course, semester) on public.subjects to authenticated;
alter table public.subjects enable row level security;

-- ---------------------------------------------------------------------------
-- Students. Enrolment numbers are stored as normalised text (trimmed, upper case, leading
-- zeros preserved). Name is a real full name, never derived from enrolment or email.
-- ---------------------------------------------------------------------------
create table public.students (
  id uuid primary key default gen_random_uuid(),
  enrollment_no text not null unique check (private.valid_enrollment(enrollment_no)),
  name text not null check (char_length(name) between 2 and 100),
  course text check (course is null or char_length(course) between 1 and 80),
  semester text check (semester is null or char_length(semester) between 1 and 20),
  user_id uuid unique,
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((user_id is null) = (activated_at is null))
);

create function private.normalize_student()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.enrollment_no := private.normalize_enrollment(new.enrollment_no);
  new.name := private.clean_text(new.name);
  new.course := private.clean_text(new.course);
  new.semester := private.clean_text(new.semester);
  if tg_op = 'UPDATE' then
    if new.enrollment_no <> old.enrollment_no then
      raise exception 'Enrollment numbers are immutable' using errcode = '42501';
    end if;
    if old.user_id is not null and new.user_id is distinct from old.user_id then
      raise exception 'This enrollment is already linked to another account' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger students_normalize before insert or update on public.students
  for each row execute function private.normalize_student();
create trigger students_touch before update on public.students
  for each row execute function private.touch_updated_at();

revoke all on public.students from anon, authenticated;
grant select on public.students to authenticated, service_role;
alter table public.students enable row level security;

create table public.student_subjects (
  student_id uuid not null references public.students (id) on delete cascade,
  subject_id uuid not null references public.subjects (id) on delete cascade,
  enrolled_via text not null default 'roster' check (enrolled_via in ('roster', 'teacher_code', 'legacy_import')),
  created_at timestamptz not null default now(),
  primary key (student_id, subject_id)
);
create index student_subjects_subject_idx on public.student_subjects (subject_id);
revoke all on public.student_subjects from anon, authenticated;
grant select on public.student_subjects to authenticated, service_role;
alter table public.student_subjects enable row level security;

-- ---------------------------------------------------------------------------
-- Sessions. The HMAC secret and precise faculty coordinates live in
-- private.session_secrets, so no API projection (SELECT *, Realtime) can reach them.
-- ---------------------------------------------------------------------------
create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects (id) on delete restrict,
  teacher_id uuid not null,
  status text not null default 'open' check (status in ('open', 'finalized', 'approved', 'ratified')),
  started_at timestamptz not null,
  expires_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 5 and 480),
  gps_required boolean not null default false,
  gps_radius_m integer check (gps_radius_m is null or gps_radius_m between 10 and 5000),
  finalized_at timestamptz,
  finalized_by uuid,
  finalized_reason text check (finalized_reason is null or finalized_reason in ('ended', 'expired')),
  approved_at timestamptz,
  approved_by uuid,
  ratified_at timestamptz,
  ratified_by uuid,
  created_at timestamptz not null default now(),
  check (expires_at > started_at),
  check (not gps_required or gps_radius_m is not null)
);
create unique index sessions_one_open_per_subject on public.sessions (subject_id) where status = 'open';
create index sessions_subject_idx on public.sessions (subject_id, started_at desc);
create index sessions_open_expiry_idx on public.sessions (expires_at) where status = 'open';

create table private.session_secrets (
  session_id uuid primary key references public.sessions (id) on delete cascade,
  secret text not null check (secret ~ '^[0-9a-f]{64}$'),
  faculty_lat double precision check (faculty_lat is null or faculty_lat between -90 and 90),
  faculty_lng double precision check (faculty_lng is null or faculty_lng between -180 and 180),
  faculty_accuracy_m double precision,
  created_at timestamptz not null default now()
);

-- Status and timing change only inside workflow functions, which set scanmark.workflow
-- for their own transaction. This also catches accidental privileged edits.
create function private.guard_session_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Sessions cannot be deleted' using errcode = '42501';
  end if;
  if coalesce(current_setting('scanmark.workflow', true), '') <> 'on' then
    raise exception 'Sessions change only through the attendance workflow functions' using errcode = '42501';
  end if;
  if new.subject_id <> old.subject_id or new.teacher_id <> old.teacher_id
     or new.started_at <> old.started_at or new.expires_at <> old.expires_at
     or new.duration_minutes <> old.duration_minutes or new.gps_required <> old.gps_required
     or new.gps_radius_m is distinct from old.gps_radius_m or new.created_at <> old.created_at then
    raise exception 'Session timing, ownership and GPS snapshot are immutable' using errcode = '42501';
  end if;
  if not ((old.status = 'open' and new.status = 'finalized')
       or (old.status = 'finalized' and new.status = 'approved')
       or (old.status = 'approved' and new.status = 'ratified')) then
    raise exception 'Invalid session transition % -> %', old.status, new.status using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger sessions_guard before update or delete on public.sessions
  for each row execute function private.guard_session_update();

revoke all on public.sessions from anon, authenticated;
grant select on public.sessions to authenticated, service_role;
alter table public.sessions enable row level security;

-- Roster snapshot taken when the session starts (plus students who enrol while it is open).
-- Absence for a closed session is always computed against this table.
create table public.session_roster (
  session_id uuid not null references public.sessions (id) on delete restrict,
  student_id uuid not null references public.students (id) on delete restrict,
  added_at timestamptz not null default now(),
  primary key (session_id, student_id)
);
create index session_roster_student_idx on public.session_roster (student_id);
create trigger session_roster_append_only before update or delete on public.session_roster
  for each row execute function private.reject_mutation();
create trigger session_roster_no_truncate before truncate on public.session_roster
  for each statement execute function private.reject_mutation();
revoke all on public.session_roster from anon, authenticated;
grant select on public.session_roster to authenticated, service_role;
alter table public.session_roster enable row level security;

-- Enrolling while a session is open adds the student to that live session's roster.
create function private.enrolment_joins_open_sessions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.session_roster (session_id, student_id)
    select s.id, new.student_id from public.sessions s
    where s.subject_id = new.subject_id and s.status = 'open'
  on conflict do nothing;
  return new;
end;
$$;
create trigger student_subjects_join_open_sessions after insert on public.student_subjects
  for each row execute function private.enrolment_joins_open_sessions();

-- ---------------------------------------------------------------------------
-- Activation codes (stored only as keyed hashes).
-- ---------------------------------------------------------------------------
create table public.student_activation (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  purpose text not null default 'activate' check (purpose in ('activate', 'reset')),
  code_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);
create unique index student_activation_one_live_code on public.student_activation (student_id, purpose)
  where used_at is null and revoked_at is null;
revoke all on public.student_activation from anon, authenticated;
grant select on public.student_activation to service_role;
alter table public.student_activation enable row level security;
-- No policies: roster codes are never readable through the client API.

create table public.subject_activation_codes (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects (id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create index subject_activation_codes_subject_idx on public.subject_activation_codes (subject_id);
revoke all on public.subject_activation_codes from anon, authenticated;
grant select (id, subject_id, expires_at, revoked_at, created_by, created_at) on public.subject_activation_codes to authenticated;
grant select on public.subject_activation_codes to service_role;
alter table public.subject_activation_codes enable row level security;

-- ---------------------------------------------------------------------------
-- Devices. A device is an approved browser installation identified by the SHA-256 of a
-- random token kept in that browser; only the hash is stored.
-- ---------------------------------------------------------------------------
create table public.student_devices (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  ua_hash text check (ua_hash is null or ua_hash ~ '^[0-9a-f]{64}$'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (active = (revoked_at is null))
);
create unique index student_devices_one_active_per_student on public.student_devices (student_id) where active;
create unique index student_devices_token_active_once on public.student_devices (token_hash) where active;
create index student_devices_token_idx on public.student_devices (token_hash);
revoke all on public.student_devices from anon, authenticated;
grant select (id, student_id, active, created_at, revoked_at) on public.student_devices to authenticated;
grant select on public.student_devices to service_role;
alter table public.student_devices enable row level security;

create table public.rebind_requests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  reason text not null check (char_length(reason) between 3 and 500),
  new_token_hash text not null check (new_token_hash ~ '^[0-9a-f]{64}$'),
  new_ua_hash text check (new_ua_hash is null or new_ua_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_role text check (decided_role is null or decided_role in ('coordinator', 'dean')),
  decided_at timestamptz,
  check ((status = 'pending') = (decided_by is null and decided_at is null))
);
create unique index rebind_requests_one_pending on public.rebind_requests (student_id) where status = 'pending';
create index rebind_requests_student_idx on public.rebind_requests (student_id, created_at desc);
revoke all on public.rebind_requests from anon, authenticated;
grant select (id, student_id, reason, status, created_at, decided_role, decided_at) on public.rebind_requests to authenticated;
grant select on public.rebind_requests to service_role;
alter table public.rebind_requests enable row level security;

create table public.device_flags (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id) on delete cascade,
  session_id uuid references public.sessions (id) on delete set null,
  kind text not null check (kind in (
    'shared_device', 'unverified_device', 'pending_device', 'rebind_near_session',
    'frequent_rebind', 'out_of_range'
  )),
  reason text not null,
  created_at timestamptz not null default now()
);
create index device_flags_student_idx on public.device_flags (student_id, created_at desc);
create index device_flags_session_idx on public.device_flags (session_id);
revoke all on public.device_flags from anon, authenticated;
grant select on public.device_flags to authenticated, service_role;
alter table public.device_flags enable row level security;

-- ---------------------------------------------------------------------------
-- Caller-scoped RLS helpers (SECURITY DEFINER to avoid recursive policy evaluation).
-- ---------------------------------------------------------------------------
create function public.my_student_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.id from public.students s where s.user_id = (select auth.uid())
$$;

create function public.teaches_subject(_subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.subjects s where s.id = _subject_id and s.teacher_id = (select auth.uid()))
$$;

create function public.enrolled_in(_subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.student_subjects ss
    join public.students s on s.id = ss.student_id
    where ss.subject_id = _subject_id and s.user_id = (select auth.uid())
  )
$$;

-- Faculty may see students enrolled in, or on a roster of, one of their subjects.
create function public.teaches_student(_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.student_subjects ss
    join public.subjects sub on sub.id = ss.subject_id
    where ss.student_id = _student_id and sub.teacher_id = (select auth.uid())
  ) or exists (
    select 1 from public.session_roster r
    join public.sessions se on se.id = r.session_id
    where r.student_id = _student_id and se.teacher_id = (select auth.uid())
  )
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.my_student_id()', 'public.teaches_subject(uuid)', 'public.enrolled_in(uuid)', 'public.teaches_student(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
create policy "faculty read own subjects" on public.subjects for select to authenticated
  using (teacher_id = (select auth.uid()));
create policy "oversight reads subjects" on public.subjects for select to authenticated
  using (public.is_oversight());
create policy "students read enrolled subjects" on public.subjects for select to authenticated
  using (public.enrolled_in(id));
create policy "faculty create own subjects" on public.subjects for insert to authenticated
  with check (teacher_id = (select auth.uid()) and public.has_role((select auth.uid()), 'faculty'));
create policy "faculty edit own subjects" on public.subjects for update to authenticated
  using (teacher_id = (select auth.uid()) and public.has_role((select auth.uid()), 'faculty'))
  with check (teacher_id = (select auth.uid()));

create policy "students read own record" on public.students for select to authenticated
  using (user_id = (select auth.uid()));
create policy "faculty read their students" on public.students for select to authenticated
  using (public.teaches_student(id));
create policy "oversight reads students" on public.students for select to authenticated
  using (public.is_oversight());

create policy "students read own enrolment" on public.student_subjects for select to authenticated
  using (student_id = public.my_student_id());
create policy "faculty read enrolment of own subjects" on public.student_subjects for select to authenticated
  using (public.teaches_subject(subject_id));
create policy "oversight reads enrolment" on public.student_subjects for select to authenticated
  using (public.is_oversight());

create policy "faculty read own sessions" on public.sessions for select to authenticated
  using (teacher_id = (select auth.uid()));
create policy "oversight reads sessions" on public.sessions for select to authenticated
  using (public.is_oversight());
create policy "students read sessions of enrolled subjects" on public.sessions for select to authenticated
  using (public.enrolled_in(subject_id));

create policy "students read own roster rows" on public.session_roster for select to authenticated
  using (student_id = public.my_student_id());
create policy "faculty read rosters of own sessions" on public.session_roster for select to authenticated
  using (exists (select 1 from public.sessions s where s.id = session_id and s.teacher_id = (select auth.uid())));
create policy "oversight reads rosters" on public.session_roster for select to authenticated
  using (public.is_oversight());

create policy "faculty read own subject codes" on public.subject_activation_codes for select to authenticated
  using (public.teaches_subject(subject_id));
create policy "oversight reads subject codes" on public.subject_activation_codes for select to authenticated
  using (public.is_oversight());

create policy "students read own devices" on public.student_devices for select to authenticated
  using (student_id = public.my_student_id());
create policy "oversight reads devices" on public.student_devices for select to authenticated
  using (public.is_oversight());

create policy "students read own rebind requests" on public.rebind_requests for select to authenticated
  using (student_id = public.my_student_id());
create policy "oversight reads rebind requests" on public.rebind_requests for select to authenticated
  using (public.is_oversight());

create policy "oversight reads flags" on public.device_flags for select to authenticated
  using (public.is_oversight());
create policy "faculty read flags of own sessions" on public.device_flags for select to authenticated
  using (session_id is not null and exists (
    select 1 from public.sessions s where s.id = session_id and s.teacher_id = (select auth.uid())
  ));
