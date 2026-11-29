-- Run ONCE in the Supabase SQL Editor (project already has migrations 1-12).
-- Migration 13: saved classrooms for laptop sessions.

-- ScanMark 13 — saved classrooms as GPS centres.
-- Laptops rarely know where they are. The coordinator or dean saves each classroom's location
-- once (captured on a phone inside the room, or coordinates copied from Google Maps), and
-- faculty pick the room when starting a session, from any device.

create function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles r
    where r.user_id = (select auth.uid()) and r.role in ('faculty', 'coordinator', 'dean')
  )
$$;
revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated, service_role;

create table public.classrooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy_m numeric(8, 1) check (accuracy_m is null or accuracy_m >= 0),
  source text not null check (source in ('device', 'manual')),
  active boolean not null default true,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index classrooms_active_name_key on public.classrooms (lower(name)) where active;
revoke all on public.classrooms from anon, authenticated;
grant select on public.classrooms to authenticated, service_role;
alter table public.classrooms enable row level security;
create policy "staff read classrooms" on public.classrooms for select to authenticated
  using (public.is_staff());
revoke insert, update, delete, truncate, references, trigger on public.classrooms from service_role;

-- Sessions remember the room they used (immutable like the rest of the GPS snapshot).
alter table public.sessions add column classroom_id uuid references public.classrooms (id);

create function public.save_classroom(
  _id uuid,
  _name text,
  _lat double precision,
  _lng double precision,
  _accuracy_m double precision,
  _source text
)
returns public.classrooms
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  nm text := private.clean_text(_name);
  result public.classrooms;
begin
  if uid is null or not (public.has_role(uid, 'coordinator') or public.has_role(uid, 'dean')) then
    raise exception 'Only a programme coordinator or the dean can manage classrooms' using errcode = '42501';
  end if;
  if nm is null or char_length(nm) > 80 then
    raise exception 'Enter a classroom name (up to 80 characters)' using errcode = '22023';
  end if;
  if _lat is null or _lng is null or not (_lat between -90 and 90) or not (_lng between -180 and 180) then
    raise exception 'Enter a valid latitude and longitude' using errcode = '22023';
  end if;
  if _source not in ('device', 'manual') then
    raise exception 'Invalid location source' using errcode = '22023';
  end if;
  if _source = 'device' and (_accuracy_m is null or not (_accuracy_m <= private.max_centre_accuracy_m())) then
    raise exception 'This device''s location is too imprecise (accuracy %). Save the room from a phone with GPS on, inside the room, or paste coordinates from Google Maps.',
      coalesce('±' || round(_accuracy_m::numeric) || ' m', 'unknown') using errcode = '22023';
  end if;
  begin
    if _id is null then
      insert into public.classrooms (name, lat, lng, accuracy_m, source, created_by, updated_by)
        values (nm, _lat, _lng, case when _source = 'device' then round(_accuracy_m::numeric, 1) end, _source, uid, uid)
        returning * into result;
    else
      update public.classrooms
        set name = nm, lat = _lat, lng = _lng,
            accuracy_m = case when _source = 'device' then round(_accuracy_m::numeric, 1) end,
            source = _source, updated_by = uid, updated_at = now()
        where id = _id and active
        returning * into result;
      if not found then
        raise exception 'Classroom not found';
      end if;
    end if;
  exception when unique_violation then
    raise exception 'A classroom named "%" already exists', nm using errcode = '23505';
  end;
  return result;
end;
$$;
revoke all on function public.save_classroom(uuid, text, double precision, double precision, double precision, text) from public, anon;
grant execute on function public.save_classroom(uuid, text, double precision, double precision, double precision, text) to authenticated;

create function public.archive_classroom(_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not (public.has_role(uid, 'coordinator') or public.has_role(uid, 'dean')) then
    raise exception 'Only a programme coordinator or the dean can manage classrooms' using errcode = '42501';
  end if;
  update public.classrooms set active = false, updated_by = uid, updated_at = now() where id = _id and active;
  if not found then
    raise exception 'Classroom not found';
  end if;
end;
$$;
revoke all on function public.archive_classroom(uuid) from public, anon;
grant execute on function public.archive_classroom(uuid) to authenticated;

-- The session guard keeps the GPS snapshot immutable; include the classroom.
create or replace function private.guard_session_update()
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
     or new.gps_radius_m is distinct from old.gps_radius_m or new.created_at <> old.created_at
     or new.classroom_id is distinct from old.classroom_id then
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

drop function public.start_session(uuid, integer, double precision, double precision, double precision);
create function public.start_session(
  _subject_id uuid,
  _duration_minutes integer default null,
  _faculty_lat double precision default null,
  _faculty_lng double precision default null,
  _faculty_accuracy_m double precision default null,
  _classroom_id uuid default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  sub public.subjects;
  cfg public.app_settings;
  existing public.sessions;
  room public.classrooms;
  minutes integer;
  t timestamptz;
  new_id uuid;
begin
  if uid is null or not public.has_role(uid, 'faculty') then
    raise exception 'Only faculty can start sessions' using errcode = '42501';
  end if;
  -- Serialises concurrent starts for the same subject.
  select * into sub from public.subjects where id = _subject_id for update;
  if not found or sub.teacher_id <> uid then
    raise exception 'You can only start sessions for your own subjects' using errcode = '42501';
  end if;
  select * into cfg from public.app_settings where id;
  minutes := coalesce(_duration_minutes, cfg.default_session_minutes);
  if minutes < 5 or minutes > 480 then
    raise exception 'Session duration must be between 5 and 480 minutes' using errcode = '22023';
  end if;

  for existing in
    select * from public.sessions where subject_id = sub.id and status = 'open' and expires_at <= private.clock()
  loop
    perform private.transition_session(existing.id, 'open', 'finalized', null, 'system', 'expired');
  end loop;

  select * into existing from public.sessions where subject_id = sub.id and status = 'open';
  if found then
    return existing.id;
  end if;

  -- A saved classroom supplies the centre, so sessions can start from any laptop.
  if cfg.gps_enabled and _classroom_id is not null then
    select * into room from public.classrooms c where c.id = _classroom_id and c.active;
    if not found then
      raise exception 'That classroom is not available. Choose another room or use your phone''s location.' using errcode = '22023';
    end if;
    _faculty_lat := room.lat;
    _faculty_lng := room.lng;
    _faculty_accuracy_m := coalesce(room.accuracy_m, 0);
  end if;

  if cfg.gps_enabled then
    if _faculty_lat is null or _faculty_lng is null
       or not (_faculty_lat between -90 and 90) or not (_faculty_lng between -180 and 180) then
      raise exception 'Location is required to start a session while GPS enforcement is on' using errcode = '22023';
    end if;
    -- The class centre must be a real GPS fix, not a city-level guess from an IP address.
    if _faculty_accuracy_m is null or not (_faculty_accuracy_m <= private.max_centre_accuracy_m()) then
      raise exception 'Your location is too imprecise (accuracy %). Start the session from your phone with GPS / precise location on, inside the classroom.',
        coalesce('±' || round(_faculty_accuracy_m::numeric) || ' m', 'unknown') using errcode = '22023';
    end if;
  end if;

  t := private.clock();
  begin
    insert into public.sessions (subject_id, teacher_id, status, started_at, expires_at, duration_minutes, gps_required, gps_radius_m, classroom_id)
    values (
      sub.id, uid, 'open', t, t + make_interval(mins => minutes), minutes,
      cfg.gps_enabled, case when cfg.gps_enabled then cfg.gps_default_radius_m end,
      case when cfg.gps_enabled then room.id end
    )
    returning id into new_id;
  exception when unique_violation then
    select id into new_id from public.sessions where subject_id = sub.id and status = 'open';
    return new_id;
  end;

  insert into private.session_secrets (session_id, secret, faculty_lat, faculty_lng, faculty_accuracy_m)
  values (
    new_id,
    encode(extensions.gen_random_bytes(32), 'hex'),
    case when cfg.gps_enabled then _faculty_lat end,
    case when cfg.gps_enabled then _faculty_lng end,
    case when cfg.gps_enabled and _faculty_accuracy_m >= 0 then _faculty_accuracy_m end
  );

  insert into public.session_roster (session_id, student_id)
    select new_id, ss.student_id from public.student_subjects ss where ss.subject_id = sub.id
  on conflict do nothing;

  return new_id;
end;
$$;
revoke all on function public.start_session(uuid, integer, double precision, double precision, double precision, uuid) from public, anon;
grant execute on function public.start_session(uuid, integer, double precision, double precision, double precision, uuid) to authenticated;
