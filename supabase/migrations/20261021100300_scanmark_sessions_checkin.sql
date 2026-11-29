-- ScanMark bootstrap 4/6 — rotating QR, claims, session lifecycle, statistics, check-in.

-- ---------------------------------------------------------------------------
-- QR rotation (centralised configuration)
--   window   = floor(server_epoch_seconds / 7)
--   QR token = first 20 hex of HMAC-SHA256(session_id || ':' || window, secret)
--   claim    = window || '.' || first 32 hex of HMAC-SHA256(session_id || ':' || window, secret || ':claim')
-- ---------------------------------------------------------------------------
create function private.qr_period_seconds() returns integer language sql immutable set search_path = '' as $$ select 7 $$;
create function private.claim_max_windows() returns integer language sql immutable set search_path = '' as $$ select 17 $$;

create function private.qr_window(_ts timestamptz)
returns bigint
language sql
stable
set search_path = ''
as $$
  select floor(extract(epoch from _ts) / private.qr_period_seconds())::bigint
$$;

create function private.qr_token(_session_id uuid, _secret text, _window bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(private.hmac_hex(_session_id::text || ':' || _window::text, _secret), 20)
$$;

create function private.claim_signature(_session_id uuid, _secret text, _window bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(private.hmac_hex(_session_id::text || ':' || _window::text, _secret || ':claim'), 32)
$$;

-- Returns null when the claim is valid at _now, otherwise a rejection code.
create function private.claim_problem(_session_id uuid, _secret text, _claim text, _now timestamptz)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  m text[];
  w bigint;
  cur bigint := private.qr_window(_now);
begin
  m := regexp_match(coalesce(_claim, ''), '^([0-9]{1,12})\.([0-9a-f]{32})$');
  if m is null then
    return 'claim_invalid';
  end if;
  w := m[1]::bigint;
  if m[2] <> private.claim_signature(_session_id, _secret, w) then
    return 'claim_invalid';
  end if;
  if w > cur then
    return 'claim_invalid';
  end if;
  if cur - w > private.claim_max_windows() then
    return 'claim_expired';
  end if;
  return null;
end;
$$;

-- Public, non-sensitive class-link information for the scan page.
create function public.checkin_info(_session_id uuid)
returns table (
  subject_name text,
  subject_code text,
  is_open boolean,
  gps_required boolean,
  gps_radius_m integer,
  expires_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select sub.name, sub.code, (s.status = 'open' and private.clock() < s.expires_at), s.gps_required, s.gps_radius_m, s.expires_at
  from public.sessions s
  join public.subjects sub on sub.id = s.subject_id
  where s.id = _session_id
$$;
revoke all on function public.checkin_info(uuid) from public;
grant execute on function public.checkin_info(uuid) to anon, authenticated, service_role;

-- Exchange a scanned QR token (current or previous window) for a ~2 minute check-in claim.
-- Server-only: the TanStack server function applies per-IP rate limiting first.
create function public.claim_checkin(_session_id uuid, _token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.sessions;
  sec private.session_secrets;
  t timestamptz := private.clock();
  cur bigint;
  claim_until timestamptz;
begin
  if _token is null or _token !~ '^[0-9a-f]{20}$' then
    return private.reject('token_invalid', 'This QR code is not valid. Scan the code on the screen again.');
  end if;
  select * into s from public.sessions where id = _session_id;
  if not found then
    return private.reject('invalid_session', 'This attendance link is not valid.');
  end if;
  if s.status <> 'open' or t >= s.expires_at then
    return private.reject('session_closed', 'This attendance session is closed.');
  end if;
  select * into sec from private.session_secrets where session_id = s.id;
  cur := private.qr_window(t);
  if _token <> private.qr_token(s.id, sec.secret, cur) and _token <> private.qr_token(s.id, sec.secret, cur - 1) then
    return private.reject('token_expired', 'This QR code has expired. Scan the code currently on the screen.');
  end if;
  claim_until := least(
    to_timestamp((cur + private.claim_max_windows() + 1) * private.qr_period_seconds()),
    s.expires_at
  );
  return jsonb_build_object(
    'ok', true,
    'claim', cur::text || '.' || private.claim_signature(s.id, sec.secret, cur),
    'claim_expires_at', claim_until,
    'server_time', t
  );
end;
$$;
revoke all on function public.claim_checkin(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_checkin(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- Session lifecycle
-- ---------------------------------------------------------------------------
create function private.session_attendance_digest(_session_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select private.sha256_hex(coalesce(string_agg(a.record_hash, ',' order by a.block_no), ''))
  from public.attendance a
  where a.session_id = _session_id
$$;

-- Locks the session row, validates the transition, updates it, and appends a signed block.
create function private.transition_session(
  _session_id uuid,
  _from text,
  _to text,
  _signer uuid,
  _signer_role text,
  _reason text default null
)
returns public.sessions
language plpgsql
volatile
set search_path = ''
as $$
declare
  s public.sessions;
  sub public.subjects;
  t timestamptz;
  block_type text;
begin
  select * into s from public.sessions where id = _session_id for update;
  if not found then
    raise exception 'Session not found';
  end if;
  if s.status <> _from then
    raise exception 'Session is %, expected %', s.status, _from using errcode = '55000';
  end if;
  select * into sub from public.subjects where id = s.subject_id;
  t := private.clock();
  perform set_config('scanmark.workflow', 'on', true);
  if _to = 'finalized' then
    update public.sessions set status = 'finalized', finalized_at = t, finalized_by = _signer, finalized_reason = _reason
      where id = s.id returning * into s;
    block_type := 'session_finalized';
  elsif _to = 'approved' then
    update public.sessions set status = 'approved', approved_at = t, approved_by = _signer
      where id = s.id returning * into s;
    block_type := 'session_approved';
  elsif _to = 'ratified' then
    update public.sessions set status = 'ratified', ratified_at = t, ratified_by = _signer
      where id = s.id returning * into s;
    block_type := 'session_ratified';
  else
    raise exception 'Unknown target status %', _to;
  end if;
  perform set_config('scanmark.workflow', '', true);

  perform private.append_block(block_type, jsonb_build_object(
    'session_id', s.id,
    'subject_id', s.subject_id,
    'subject_code', sub.code,
    'from_status', _from,
    'to_status', _to,
    'reason', coalesce(_reason, ''),
    'present_count', (select count(*) from public.attendance a where a.session_id = s.id),
    'roster_count', (select count(*) from public.session_roster r where r.session_id = s.id),
    'attendance_digest', private.session_attendance_digest(s.id),
    'at', private.canonical_ts(t)
  ), _signer, _signer_role);
  return s;
end;
$$;

-- Finalises every open session whose time is up (system signer). Safe to call often.
create function public.finalize_expired_sessions()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  ids uuid[];
  sid uuid;
  n integer := 0;
begin
  select coalesce(array_agg(s.id order by s.expires_at), '{}') into ids
  from (
    select id, expires_at from public.sessions
    where status = 'open' and expires_at <= private.clock()
    order by expires_at
    for update skip locked
  ) s;
  foreach sid in array ids loop
    perform private.transition_session(sid, 'open', 'finalized', null, 'system', 'expired');
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.finalize_expired_sessions() from public, anon;
grant execute on function public.finalize_expired_sessions() to authenticated, service_role;

create function public.start_session(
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
revoke all on function public.start_session(uuid, integer, double precision, double precision, double precision) from public, anon;
grant execute on function public.start_session(uuid, integer, double precision, double precision, double precision) to authenticated;

create function public.end_session(_session_id uuid)
returns public.sessions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  owner uuid;
begin
  select teacher_id into owner from public.sessions where id = _session_id;
  if uid is null or owner is distinct from uid or not public.has_role(uid, 'faculty') then
    raise exception 'Only the faculty owner can end this session' using errcode = '42501';
  end if;
  return private.transition_session(_session_id, 'open', 'finalized', uid, 'faculty', 'ended');
end;
$$;

create function public.approve_session(_session_id uuid)
returns public.sessions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not public.has_role(uid, 'coordinator') then
    raise exception 'Only a program coordinator can approve sessions' using errcode = '42501';
  end if;
  return private.transition_session(_session_id, 'finalized', 'approved', uid, 'coordinator');
end;
$$;

create function public.ratify_session(_session_id uuid)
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
    raise exception 'Only a dean can ratify sessions' using errcode = '42501';
  end if;
  return private.transition_session(_session_id, 'approved', 'ratified', uid, 'dean');
end;
$$;

revoke all on function public.end_session(uuid) from public, anon;
revoke all on function public.approve_session(uuid) from public, anon;
revoke all on function public.ratify_session(uuid) from public, anon;
grant execute on function public.end_session(uuid) to authenticated;
grant execute on function public.approve_session(uuid) to authenticated;
grant execute on function public.ratify_session(uuid) to authenticated;

-- Live QR for the faculty owner: token + server-timed countdown, never the secret.
create function public.qr_state(_session_id uuid)
returns table (
  token text,
  seconds_left numeric,
  window_index bigint,
  status text,
  expires_at timestamptz,
  server_time timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  s public.sessions;
  sec private.session_secrets;
  t timestamptz;
  w bigint;
begin
  select * into s from public.sessions where id = _session_id;
  if not found or uid is null or s.teacher_id <> uid then
    raise exception 'Only the faculty owner can display this QR code' using errcode = '42501';
  end if;
  t := private.clock();
  if s.status = 'open' and t >= s.expires_at then
    s := private.transition_session(s.id, 'open', 'finalized', null, 'system', 'expired');
  end if;
  w := private.qr_window(t);
  if s.status <> 'open' then
    return query select null::text, 0::numeric, w, s.status, s.expires_at, t;
    return;
  end if;
  select * into sec from private.session_secrets where session_id = s.id;
  return query select
    private.qr_token(s.id, sec.secret, w),
    round(((w + 1) * private.qr_period_seconds())::numeric - extract(epoch from t)::numeric, 3),
    w,
    s.status,
    s.expires_at,
    t;
end;
$$;
revoke all on function public.qr_state(uuid) from public, anon;
grant execute on function public.qr_state(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Statistics. Completed sessions (status <> open) on the student's roster form the
-- denominator; open sessions are reported separately. 0 completed => percent null (N/A).
-- ---------------------------------------------------------------------------
create function private.subject_stats(_student_id uuid, _subject_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with rs as (
    select s.id, s.status,
           exists (select 1 from public.effective_attendance e where e.session_id = s.id and e.student_id = _student_id) as present
    from public.sessions s
    join public.session_roster r on r.session_id = s.id and r.student_id = _student_id
    where s.subject_id = _subject_id
  )
  select jsonb_build_object(
    'completed_sessions', count(*) filter (where status <> 'open'),
    'attended_sessions', count(*) filter (where status <> 'open' and present),
    'percent', case when count(*) filter (where status <> 'open') = 0 then null
                    else round(100.0 * count(*) filter (where status <> 'open' and present)
                               / count(*) filter (where status <> 'open'), 1) end,
    'live_sessions', count(*) filter (where status = 'open'),
    'live_present', count(*) filter (where status = 'open' and present)
  )
  from rs
$$;

create function private.receipt(_attendance_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'ok', true,
    'attendance_id', a.id,
    'session_id', a.session_id,
    'subject_id', a.subject_id,
    'subject_name', sub.name,
    'subject_code', sub.code,
    'student_name', a.student_name,
    'enrollment_no', a.enrollment_no,
    'marked_at', a.marked_at,
    'block_no', a.block_no,
    'record_hash', a.record_hash,
    'prev_hash', a.prev_hash,
    'ledger_index', a.ledger_index,
    'block_hash', b.block_hash,
    'location_captured', a.gps_lat is not null,
    'stats', private.subject_stats(a.student_id, a.subject_id)
  )
  from public.attendance a
  join public.subjects sub on sub.id = a.subject_id
  join public.ledger_blocks b on b.block_index = a.ledger_index
  where a.id = _attendance_id
$$;

create function private.distance_m(_lat1 double precision, _lng1 double precision, _lat2 double precision, _lng2 double precision)
returns double precision
language sql
immutable
strict
set search_path = ''
as $$
  select 2 * 6371008.8 * asin(least(1, sqrt(
    power(sin(radians(_lat2 - _lat1) / 2), 2)
    + cos(radians(_lat1)) * cos(radians(_lat2)) * power(sin(radians(_lng2 - _lng1) / 2), 2)
  )))
$$;

-- Rejected-attempt flags must survive the rejection, so check_in returns structured
-- rejections instead of raising after writing a flag.
create function private.flag(_student_id uuid, _session_id uuid, _kind text, _reason text)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.device_flags (student_id, session_id, kind, reason) values (_student_id, _session_id, _kind, left(_reason, 500))
$$;

-- ---------------------------------------------------------------------------
-- Check-in. Server-only (service_role): the TanStack server function verifies the bearer
-- token, rate-limits, and passes the verified user id. Attendance row, record hash and
-- ledger block commit together or not at all.
-- ---------------------------------------------------------------------------
create function public.check_in(
  _user_id uuid,
  _session_id uuid,
  _claim text,
  _device_hash text,
  _lat double precision default null,
  _lng double precision default null,
  _accuracy_m double precision default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  st public.students;
  s public.sessions;
  sec private.session_secrets;
  sub public.subjects;
  existing_id uuid;
  device_owner uuid;
  problem text;
  t timestamptz;
  dist double precision;
  prev text;
  bno bigint;
  rhash text;
  blk public.ledger_blocks;
  att_id uuid;
begin
  if _user_id is null or _session_id is null then
    return private.reject('invalid_request', 'Missing account or session.');
  end if;
  if _device_hash is null or _device_hash !~ '^[0-9a-f]{64}$' then
    return private.reject('invalid_request', 'Missing or invalid device token.');
  end if;
  if (_lat is null) <> (_lng is null)
     or (_lat is not null and not (_lat between -90 and 90 and _lng between -180 and 180)) then
    return private.reject('invalid_location', 'The reported location is not a valid coordinate.');
  end if;
  if _accuracy_m is not null and not (_accuracy_m >= 0 and _accuracy_m < 1000000) then
    return private.reject('invalid_location', 'The reported location accuracy is not valid.');
  end if;

  select * into st from public.students where user_id = _user_id;
  if not found then
    return private.reject('not_student', 'This account is not linked to an activated student record.');
  end if;

  -- FOR SHARE: concurrent check-ins proceed; end/approve (FOR UPDATE) wait for them and
  -- vice versa, so no attendance can be written after a committed closure.
  select * into s from public.sessions where id = _session_id for share;
  if not found then
    return private.reject('invalid_session', 'This attendance link is not valid.');
  end if;
  t := private.clock();
  if s.status <> 'open' or t >= s.expires_at then
    return private.reject('session_closed', 'This attendance session is closed.');
  end if;
  select * into sec from private.session_secrets where session_id = s.id;
  problem := private.claim_problem(s.id, sec.secret, _claim, t);
  if problem is not null then
    return private.reject(problem, case problem
      when 'claim_expired' then 'Your scan has expired. Scan the QR code on the screen again.'
      else 'This scan is not valid. Scan the QR code on the screen again.' end);
  end if;

  -- Device binding
  select d.student_id into device_owner from public.student_devices d where d.token_hash = _device_hash and d.active;
  if device_owner is not null and device_owner <> st.id then
    perform private.flag(st.id, s.id, 'shared_device', 'Check-in attempted from a browser approved for another student.');
    perform private.flag(device_owner, s.id, 'shared_device', 'This student''s approved browser was used in another student''s check-in attempt.');
    return private.reject('shared_device', 'This browser is registered to a different student. Each student must check in from their own approved device.');
  end if;
  if device_owner is null then
    if exists (select 1 from public.rebind_requests r where r.student_id = st.id and r.status = 'pending' and r.new_token_hash = _device_hash) then
      perform private.flag(st.id, s.id, 'pending_device', 'Check-in attempted while a device change is pending.');
      return private.reject('device_pending', 'Your device change is waiting for coordinator approval.');
    end if;
    perform private.flag(st.id, s.id, 'unverified_device', 'Check-in attempted from a browser that is not approved for this student.');
    return private.reject('device_not_approved', 'This device is not approved for your account. Request a device change for coordinator approval.');
  end if;
  if exists (select 1 from public.attendance a where a.session_id = s.id and a.device_hash = _device_hash and a.student_id <> st.id) then
    perform private.flag(st.id, s.id, 'shared_device', 'This browser was already used for another student''s check-in in this session.');
    return private.reject('shared_device', 'This browser was already used to check in another student for this class.');
  end if;

  if not exists (select 1 from public.student_subjects ss where ss.student_id = st.id and ss.subject_id = s.subject_id) then
    return private.reject('not_enrolled', 'You are not enrolled in this subject. Ask your teacher for the subject activation code.');
  end if;

  select a.id into existing_id from public.attendance a where a.session_id = s.id and a.student_id = st.id;
  if existing_id is not null then
    return private.receipt(existing_id) || jsonb_build_object('duplicate', true);
  end if;

  if s.gps_required then
    if _lat is null then
      return private.reject('location_required', 'This class requires your location. Allow location access and press Mark Present again.');
    end if;
    dist := private.distance_m(sec.faculty_lat, sec.faculty_lng, _lat, _lng);
    if dist > s.gps_radius_m then
      perform private.flag(st.id, s.id, 'out_of_range', format('Check-in attempted %s m from the classroom (limit %s m).', round(dist::numeric), s.gps_radius_m));
      return private.reject('out_of_range',
        format('You appear to be about %s m from the classroom; the limit is %s m.', round(dist::numeric), s.gps_radius_m),
        jsonb_build_object('distance_m', round(dist::numeric), 'radius_m', s.gps_radius_m));
    end if;
  end if;

  perform private.lock_attendance_chain();

  -- A parallel submission may have committed while we waited for the chain lock.
  select a.id into existing_id from public.attendance a where a.session_id = s.id and a.student_id = st.id;
  if existing_id is not null then
    return private.receipt(existing_id) || jsonb_build_object('duplicate', true);
  end if;

  t := private.clock();
  if t >= s.expires_at then
    return private.reject('session_closed', 'This attendance session is closed.');
  end if;

  insert into public.session_roster (session_id, student_id) values (s.id, st.id) on conflict do nothing;

  select a.record_hash into prev from public.attendance a order by a.block_no desc limit 1;
  prev := coalesce(prev, repeat('0', 64));
  bno := nextval('private.attendance_block_seq');
  rhash := private.attendance_record_hash(bno, prev, s.id, st.enrollment_no, t);
  select * into sub from public.subjects where id = s.subject_id;

  blk := private.append_block('checkin', jsonb_build_object(
    'session_id', s.id,
    'subject_id', s.subject_id,
    'subject_code', sub.code,
    'enrollment_hash', private.enrollment_hash(st.enrollment_no),
    'marked_at', private.canonical_ts(t),
    'block_no', bno,
    'record_hash', rhash,
    'prev_hash', prev,
    'gps_required', s.gps_required,
    'location_captured', _lat is not null
  ), _user_id, 'student');

  insert into public.attendance (
    session_id, subject_id, teacher_id, student_id, enrollment_no, student_name, marked_at,
    block_no, record_hash, prev_hash, device_hash, ledger_index, gps_lat, gps_lng, gps_accuracy_m
  ) values (
    s.id, s.subject_id, s.teacher_id, st.id, st.enrollment_no, st.name, t,
    bno, rhash, prev, _device_hash, blk.block_index,
    round(_lat::numeric, 4), round(_lng::numeric, 4), round(_accuracy_m::numeric, 1)
  )
  returning id into att_id;

  return private.receipt(att_id) || jsonb_build_object('duplicate', false);
end;
$$;
revoke all on function public.check_in(uuid, uuid, text, text, double precision, double precision, double precision) from public, anon, authenticated;
grant execute on function public.check_in(uuid, uuid, text, text, double precision, double precision, double precision) to service_role;

-- ---------------------------------------------------------------------------
-- Read helpers for dashboards (SECURITY INVOKER: RLS of the caller applies).
-- ---------------------------------------------------------------------------
create function public.session_summaries(_subject_id uuid default null)
returns table (
  id uuid,
  subject_id uuid,
  subject_name text,
  subject_code text,
  teacher_id uuid,
  status text,
  started_at timestamptz,
  expires_at timestamptz,
  finalized_at timestamptz,
  gps_required boolean,
  present_count bigint,
  roster_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.id, s.subject_id, sub.name, sub.code, s.teacher_id, s.status, s.started_at, s.expires_at, s.finalized_at, s.gps_required,
         (select count(*) from public.effective_attendance e where e.session_id = s.id),
         (select count(*) from public.session_roster r where r.session_id = s.id)
  from public.sessions s
  join public.subjects sub on sub.id = s.subject_id
  where _subject_id is null or s.subject_id = _subject_id
  order by s.started_at desc
  limit 500
$$;
revoke all on function public.session_summaries(uuid) from public, anon;
grant execute on function public.session_summaries(uuid) to authenticated;

-- Absent = session roster minus effectively present, matched on immutable student_id.
create function public.session_absentees(_session_id uuid)
returns table (student_id uuid, enrollment_no text, name text)
language sql
stable
security invoker
set search_path = ''
as $$
  select st.id, st.enrollment_no, st.name
  from public.session_roster r
  join public.students st on st.id = r.student_id
  where r.session_id = _session_id
    and not exists (select 1 from public.effective_attendance e where e.session_id = r.session_id and e.student_id = r.student_id)
  order by st.enrollment_no
$$;
revoke all on function public.session_absentees(uuid) from public, anon;
grant execute on function public.session_absentees(uuid) to authenticated;
