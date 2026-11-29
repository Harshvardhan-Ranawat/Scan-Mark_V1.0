-- Run ONCE in the Supabase SQL Editor on a project that already has migrations 1-6.
-- Contains migrations 7 (decimal GPS radius) and 8 (personal-code-only activation).

-- ScanMark 7 — decimal GPS radius (minimum 3 m) so a classroom can be limited to e.g. a
-- 7 m diameter (3.5 m radius). Phone GPS is often only accurate to 5-20 m, so very small
-- radii will reject some genuine students; the radius stays a dean-controlled setting.

alter table public.app_settings drop constraint if exists app_settings_gps_default_radius_m_check;
alter table public.app_settings
  alter column gps_default_radius_m type numeric(6, 1),
  add constraint app_settings_gps_default_radius_m_check check (gps_default_radius_m between 3 and 5000);

-- Session rows are workflow-guarded; the type change rewrites values without changing them.
alter table public.sessions drop constraint if exists sessions_gps_radius_m_check;
alter table public.sessions
  alter column gps_radius_m type numeric(6, 1),
  add constraint sessions_gps_radius_m_check check (gps_radius_m is null or gps_radius_m between 3 and 5000);

drop function public.checkin_info(uuid);
create function public.checkin_info(_session_id uuid)
returns table (
  subject_name text,
  subject_code text,
  is_open boolean,
  gps_required boolean,
  gps_radius_m numeric,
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

drop function public.update_settings(boolean, integer, text, integer, integer, text[]);
create function public.update_settings(
  _gps_enabled boolean,
  _gps_default_radius_m numeric,
  _institution_timezone text,
  _default_session_minutes integer,
  _checkin_rate_limit_per_minute integer,
  _staff_email_domains text[]
)
returns public.app_settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  result public.app_settings;
begin
  if uid is null or not public.has_role(uid, 'dean') then
    raise exception 'Only a dean can change settings' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = _institution_timezone) then
    raise exception 'Unknown time zone: %', _institution_timezone;
  end if;
  update public.app_settings set
    gps_enabled = _gps_enabled,
    gps_default_radius_m = round(_gps_default_radius_m, 1),
    institution_timezone = _institution_timezone,
    default_session_minutes = _default_session_minutes,
    checkin_rate_limit_per_minute = _checkin_rate_limit_per_minute,
    staff_email_domains = (
      select coalesce(array_agg(distinct lower(btrim(d))), '{}')
      from unnest(coalesce(_staff_email_domains, '{}')) as d
      where btrim(d) <> ''
    ),
    updated_at = now(),
    updated_by = uid
  where id
  returning * into result;
  return result;
end;
$$;
revoke all on function public.update_settings(boolean, numeric, text, integer, integer, text[]) from public, anon;
grant execute on function public.update_settings(boolean, numeric, text, integer, integer, text[]) to authenticated;

-- ScanMark 8 — anti-proxy activation policy.
-- A browser cannot reveal a phone's hardware identity, so the same phone can hold several
-- browser "devices". The effective control is at account creation: by default only the
-- personal, single-use roster code issued by a coordinator can activate an account. Shared
-- class codes then only let already-activated students join a subject. A dean may re-enable
-- class-code self-registration (e.g. for students not on any roster).

alter table public.app_settings
  add column allow_class_code_activation boolean not null default false;

create or replace function private.resolve_activation(_enrollment text, _code text, _lock boolean)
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
    -- Anti-proxy policy: shared class codes cannot create accounts unless a dean allows it.
    if not (select s.allow_class_code_activation from public.app_settings s where s.id) then
      return private.reject('class_code_not_allowed',
        'Class codes cannot activate new accounts. Use the personal activation code from your program coordinator.');
    end if;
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

create function public.set_class_code_activation(_allowed boolean)
returns public.app_settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  result public.app_settings;
begin
  if uid is null or not public.has_role(uid, 'dean') then
    raise exception 'Only a dean can change settings' using errcode = '42501';
  end if;
  update public.app_settings
    set allow_class_code_activation = coalesce(_allowed, false), updated_at = now(), updated_by = uid
    where id
    returning * into result;
  return result;
end;
$$;
revoke all on function public.set_class_code_activation(boolean) from public, anon;
grant execute on function public.set_class_code_activation(boolean) to authenticated;
