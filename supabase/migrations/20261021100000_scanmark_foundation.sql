-- ScanMark bootstrap 1/6 — extensions, private schema, shared helpers, settings, roles.
--
-- Conventions used by every ScanMark migration:
--   * Every public table follows: CREATE TABLE -> REVOKE/GRANT -> ENABLE RLS -> CREATE POLICY.
--   * Supabase grants new public tables/functions to anon + authenticated by default, so each
--     object revokes those defaults explicitly before granting narrowly.
--   * Privileged helpers live in schema "private", which PostgREST never exposes and which
--     anon/authenticated cannot use.
--   * All SECURITY DEFINER functions pin search_path = '' and schema-qualify every reference.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Clock. All attendance decisions use server time from this function.
-- private.clock_offset stays empty in production; the automated test suite inserts an
-- offset to exercise QR/claim/expiry boundaries. Only the database owner can write it.
-- ---------------------------------------------------------------------------
create table private.clock_offset (
  id boolean primary key default true check (id),
  offset_interval interval not null default interval '0'
);

create function private.clock()
returns timestamptz
language sql
volatile
set search_path = ''
as $$
  select clock_timestamp() + coalesce((select c.offset_interval from private.clock_offset c where c.id), interval '0')
$$;

-- ---------------------------------------------------------------------------
-- Hashing and canonical serialisation.
-- ---------------------------------------------------------------------------
create function private.sha256_hex(_value text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select encode(extensions.digest(convert_to(_value, 'UTF8'), 'sha256'), 'hex')
$$;

create function private.hmac_hex(_data text, _key text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select encode(extensions.hmac(convert_to(_data, 'UTF8'), convert_to(_key, 'UTF8'), 'sha256'), 'hex')
$$;

-- Canonical UTC timestamp used in every hash input: YYYY-MM-DDTHH:MM:SS.USZ (microseconds).
create function private.canonical_ts(_ts timestamptz)
returns text
language sql
stable
strict
set search_path = ''
as $$
  select to_char(_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;

-- Canonical JSON used for ledger payload hashing (mirrored by src/lib/ledger-verify.ts):
--   objects: keys sorted bytewise (keys are ASCII), no whitespace;
--   arrays: original order; strings: JSON escaping; numbers: integers only; true/false/null.
create function private.canonical_json(_j jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  t text;
  r text;
begin
  if _j is null then
    return 'null';
  end if;
  t := jsonb_typeof(_j);
  if t = 'object' then
    select '{' || coalesce(string_agg(to_jsonb(e.k)::text || ':' || private.canonical_json(e.v), ',' order by e.k collate "C"), '') || '}'
      into r
      from jsonb_each(_j) as e(k, v);
    return r;
  elsif t = 'array' then
    select '[' || coalesce(string_agg(private.canonical_json(a.v), ',' order by a.ord), '') || ']'
      into r
      from jsonb_array_elements(_j) with ordinality as a(v, ord);
    return r;
  elsif t = 'number' then
    if _j::text !~ '^-?(0|[1-9][0-9]*)$' then
      raise exception 'canonical_json: ledger payload numbers must be integers (got %)', _j::text;
    end if;
    return _j::text;
  else
    return _j::text;
  end if;
end;
$$;

-- Installation-specific peppers. Generated once here, never exposed through the API.
create table private.app_secrets (
  id boolean primary key default true check (id),
  enrollment_pepper text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  code_pepper text not null default encode(extensions.gen_random_bytes(32), 'hex')
);
insert into private.app_secrets default values;

create function private.code_hash(_code text)
returns text
language sql
stable
set search_path = ''
as $$
  select private.hmac_hex('code:' || upper(regexp_replace(coalesce(_code, ''), '[\s-]', '', 'g')),
                          (select s.code_pepper from private.app_secrets s where s.id))
$$;

create function private.enrollment_hash(_enrollment text)
returns text
language sql
stable
set search_path = ''
as $$
  select private.hmac_hex('enrollment:' || _enrollment, (select s.enrollment_pepper from private.app_secrets s where s.id))
$$;

-- Human-friendly random code from an unambiguous 32-symbol alphabet (256 % 32 = 0, so unbiased).
create function private.random_code(_length integer)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea := extensions.gen_random_bytes(_length);
  out text := '';
begin
  for i in 0 .. _length - 1 loop
    out := out || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  return out;
end;
$$;

create function private.normalize_enrollment(_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(btrim(coalesce(_value, '')))
$$;

create function private.valid_enrollment(_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(_value ~ '^[A-Z0-9][A-Z0-9/._-]{2,39}$', false)
$$;

create function private.clean_text(_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(btrim(coalesce(_value, '')), '\s+', ' ', 'g'), '')
$$;

create function private.reject(_code text, _message text, _extra jsonb default '{}'::jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('ok', false, 'code', _code, 'message', _message) || coalesce(_extra, '{}'::jsonb)
$$;

-- Generic append-only guard used by attendance, ledger_blocks and session_roster.
create function private.reject_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only; % is not permitted', tg_table_name, tg_op
    using errcode = '42501';
end;
$$;

create function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Advisory lock keys. Lock order everywhere: row locks -> attendance chain -> ledger.
create function private.lock_attendance_chain()
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(726101, 1)
$$;

create function private.lock_ledger()
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(726101, 2)
$$;

-- ---------------------------------------------------------------------------
-- Shared, database-backed rate limiting (fixed windows). Called by server functions in its
-- own statement/transaction so that a rejected request still counts.
-- ---------------------------------------------------------------------------
create table private.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);

create function private.rate_limit_hit(_bucket text, _max integer, _window_seconds integer)
returns boolean
language plpgsql
volatile
set search_path = ''
as $$
declare
  w timestamptz;
  n integer;
begin
  if _bucket is null or length(_bucket) > 200 or _max < 1 or _window_seconds < 1 or _window_seconds > 86400 then
    raise exception 'invalid rate limit arguments';
  end if;
  w := to_timestamp(floor(extract(epoch from private.clock()) / _window_seconds) * _window_seconds);
  insert into private.rate_limits as r (bucket, window_start, hits)
  values (_bucket, w, 1)
  on conflict (bucket, window_start) do update set hits = r.hits + 1
  returning r.hits into n;
  if random() < 0.01 then
    delete from private.rate_limits where window_start < private.clock() - interval '1 day';
  end if;
  return n <= _max;
end;
$$;

create function public.rate_limit_hit(_bucket text, _max integer, _window_seconds integer)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  select private.rate_limit_hit(_bucket, _max, _window_seconds)
$$;
revoke all on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('student', 'faculty', 'coordinator', 'dean');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.app_role not null,
  granted_by uuid,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);
revoke all on public.user_roles from anon, authenticated;
grant select on public.user_roles to authenticated;
grant select on public.user_roles to service_role;
alter table public.user_roles enable row level security;

create function public.has_role(_user_id uuid, _role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.user_roles r where r.user_id = _user_id and r.role = _role)
$$;
revoke all on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;

-- Caller-scoped helpers for RLS policies (they only ever describe the caller).
create function public.is_oversight()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles r
    where r.user_id = (select auth.uid()) and r.role in ('coordinator', 'dean')
  )
$$;
revoke all on function public.is_oversight() from public, anon;
grant execute on function public.is_oversight() to authenticated, service_role;

create policy "users read their own roles"
  on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()));

create policy "deans read all roles"
  on public.user_roles for select to authenticated
  using (public.has_role((select auth.uid()), 'dean'));

-- A login is either a student or staff, never both.
create function private.guard_role_mix()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.role = 'student' and exists (
    select 1 from public.user_roles r where r.user_id = new.user_id and r.role <> 'student'
  ) then
    raise exception 'A staff account cannot also be a student account' using errcode = '42501';
  end if;
  if new.role <> 'student' and exists (
    select 1 from public.user_roles r where r.user_id = new.user_id and r.role = 'student'
  ) then
    raise exception 'A student account cannot be granted staff roles' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger user_roles_guard_mix
  before insert or update on public.user_roles
  for each row execute function private.guard_role_mix();

-- Highest staff designation, used as ledger signer_role.
create function private.staff_signer_role(_user_id uuid, _preferred public.app_role)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when public.has_role(_user_id, _preferred) then _preferred::text
    when public.has_role(_user_id, 'dean') then 'dean'
    when public.has_role(_user_id, 'coordinator') then 'coordinator'
    when public.has_role(_user_id, 'faculty') then 'faculty'
    else null
  end
$$;

-- ---------------------------------------------------------------------------
-- Settings (single row). Readable by signed-in users, changed only by a dean.
-- ---------------------------------------------------------------------------
create table public.app_settings (
  id boolean primary key default true check (id),
  gps_enabled boolean not null default false,
  gps_default_radius_m integer not null default 100 check (gps_default_radius_m between 10 and 5000),
  institution_timezone text not null default 'Asia/Kolkata',
  default_session_minutes integer not null default 60 check (default_session_minutes between 5 and 480),
  checkin_rate_limit_per_minute integer not null default 10 check (checkin_rate_limit_per_minute between 1 and 120),
  staff_email_domains text[] not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by uuid
);
revoke all on public.app_settings from anon, authenticated;
grant select on public.app_settings to authenticated, service_role;
alter table public.app_settings enable row level security;

create policy "signed-in users read settings"
  on public.app_settings for select to authenticated
  using (true);

insert into public.app_settings default values;

create function public.update_settings(
  _gps_enabled boolean,
  _gps_default_radius_m integer,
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
    gps_default_radius_m = _gps_default_radius_m,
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
revoke all on function public.update_settings(boolean, integer, text, integer, integer, text[]) from public, anon;
grant execute on function public.update_settings(boolean, integer, text, integer, integer, text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- Staff role requests
-- ---------------------------------------------------------------------------
create table public.role_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  email text not null,
  full_name text not null default '',
  requested_role public.app_role not null check (requested_role in ('coordinator', 'dean')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  check ((status = 'pending') = (decided_by is null and decided_at is null))
);
create unique index role_requests_one_pending_per_user on public.role_requests (user_id) where status = 'pending';
revoke all on public.role_requests from anon, authenticated;
grant select on public.role_requests to authenticated, service_role;
alter table public.role_requests enable row level security;

create policy "users read their own role requests"
  on public.role_requests for select to authenticated
  using (user_id = (select auth.uid()));

create policy "deans read all role requests"
  on public.role_requests for select to authenticated
  using (public.has_role((select auth.uid()), 'dean'));

-- Staff onboarding. The requested role (from the signup form) is only a request:
--   faculty  -> granted when the email is confirmed and (if configured) on an allowed domain;
--   coordinator/dean -> a pending role_request that only an existing dean may decide.
create function public.request_staff_access(_requested_role public.app_role)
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
  if _requested_role is null or _requested_role = 'student' then
    return private.reject('invalid_role', 'Choose faculty, coordinator or dean.');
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

  if _requested_role = 'faculty' then
    select s.staff_email_domains into domains from public.app_settings s where s.id;
    domain := lower(split_part(u.email, '@', 2));
    if coalesce(array_length(domains, 1), 0) > 0 and not (domain = any (domains)) then
      return private.reject('domain_not_allowed', 'Faculty accounts must use an institution email address.');
    end if;
    insert into public.user_roles (user_id, role, granted_by) values (uid, 'faculty', null)
      on conflict (user_id, role) do nothing;
    return jsonb_build_object('ok', true, 'status', 'granted', 'role', 'faculty');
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
revoke all on function public.request_staff_access(public.app_role) from public, anon;
grant execute on function public.request_staff_access(public.app_role) to authenticated;

create function public.decide_role_request(_request_id uuid, _approve boolean)
returns public.role_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  req public.role_requests;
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
    insert into public.user_roles (user_id, role, granted_by) values (req.user_id, req.requested_role, uid)
      on conflict (user_id, role) do nothing;
  end if;
  update public.role_requests
    set status = case when _approve then 'approved' else 'rejected' end,
        decided_by = uid,
        decided_at = now()
    where id = req.id
    returning * into req;
  return req;
end;
$$;
revoke all on function public.decide_role_request(uuid, boolean) from public, anon;
grant execute on function public.decide_role_request(uuid, boolean) to authenticated;

-- One-time administrator action (SQL Editor only): make an existing Auth user the first dean.
--   select private.bootstrap_first_dean('<auth user uuid>');
create function private.bootstrap_first_dean(_user_id uuid)
returns text
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.user_roles r where r.role = 'dean') then
    raise exception 'A dean already exists; further deans are approved through role requests';
  end if;
  if not exists (select 1 from auth.users u where u.id = _user_id) then
    raise exception 'No Auth user with id %', _user_id;
  end if;
  insert into public.user_roles (user_id, role) values (_user_id, 'dean');
  return 'Dean role granted';
end;
$$;
revoke all on function private.bootstrap_first_dean(uuid) from public;
