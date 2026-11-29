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
