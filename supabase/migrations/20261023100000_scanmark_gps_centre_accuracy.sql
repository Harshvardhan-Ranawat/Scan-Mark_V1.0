-- ScanMark 12 — trustworthy class centre for GPS enforcement.
-- Laptops/desktops without GPS report a location guessed from the IP address, often hundreds
-- of km away, which made every student appear far from the class. The centre must now be a
-- precise fix (<= 50 m reported accuracy), and the session owner can re-capture it from a phone
-- while the session is open.

create function private.max_centre_accuracy_m()
returns numeric
language sql
immutable
set search_path = ''
as $$ select 50::numeric $$;

create or replace function public.start_session(
  _subject_id uuid,
  _duration_minutes integer default null,
  _faculty_lat double precision default null,
  _faculty_lng double precision default null,
  _faculty_accuracy_m double precision default null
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
    insert into public.sessions (subject_id, teacher_id, status, started_at, expires_at, duration_minutes, gps_required, gps_radius_m)
    values (
      sub.id, uid, 'open', t, t + make_interval(mins => minutes), minutes,
      cfg.gps_enabled, case when cfg.gps_enabled then cfg.gps_default_radius_m end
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

create function public.update_session_location(
  _session_id uuid,
  _lat double precision,
  _lng double precision,
  _accuracy_m double precision
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  s public.sessions;
begin
  select * into s from public.sessions where id = _session_id for update;
  if not found or uid is null or s.teacher_id <> uid then
    raise exception 'Only the faculty owner can set the class location' using errcode = '42501';
  end if;
  if s.status <> 'open' or private.clock() >= s.expires_at then
    raise exception 'This session is closed' using errcode = '55000';
  end if;
  if not s.gps_required then
    raise exception 'Location is not enforced for this session' using errcode = '22023';
  end if;
  if _lat is null or _lng is null or not (_lat between -90 and 90) or not (_lng between -180 and 180) then
    raise exception 'Invalid location' using errcode = '22023';
  end if;
  if _accuracy_m is null or not (_accuracy_m <= private.max_centre_accuracy_m()) then
    raise exception 'Your location is too imprecise (accuracy %). Use your phone with GPS / precise location on, inside the classroom.',
      coalesce('±' || round(_accuracy_m::numeric) || ' m', 'unknown') using errcode = '22023';
  end if;
  update private.session_secrets
    set faculty_lat = _lat, faculty_lng = _lng, faculty_accuracy_m = _accuracy_m
    where session_id = s.id;
  return jsonb_build_object('ok', true, 'accuracy_m', round(_accuracy_m::numeric));
end;
$$;
revoke all on function public.update_session_location(uuid, double precision, double precision, double precision) from public, anon;
grant execute on function public.update_session_location(uuid, double precision, double precision, double precision) to authenticated;
