-- ScanMark bootstrap 6/6 — verification, sanitised explorer, Realtime, privilege audit.

-- Recomputes the whole chain: contiguous indexes, previous links, payload and block hashes.
create function public.verify_chain()
returns table (valid boolean, checked bigint, first_broken_index bigint, reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  b public.ledger_blocks;
  expected_index bigint := 0;
  prev_hash text := repeat('0', 64);
  prev_ts timestamptz;
  n bigint := 0;
begin
  for b in select * from public.ledger_blocks order by block_index loop
    n := n + 1;
    if b.block_index <> expected_index then
      return query select false, n, expected_index, 'missing block (index gap)';
      return;
    end if;
    if b.previous_hash <> prev_hash then
      return query select false, n, b.block_index, 'previous_hash does not match the prior block';
      return;
    end if;
    if b.payload_hash <> private.sha256_hex(private.canonical_json(b.payload)) then
      return query select false, n, b.block_index, 'payload_hash does not match payload';
      return;
    end if;
    if b.block_hash <> private.block_hash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash) then
      return query select false, n, b.block_index, 'block_hash does not match block contents';
      return;
    end if;
    if prev_ts is not null and b.ts < prev_ts then
      return query select false, n, b.block_index, 'timestamp goes backwards';
      return;
    end if;
    prev_hash := b.block_hash;
    prev_ts := b.ts;
    expected_index := expected_index + 1;
  end loop;
  if n = 0 then
    return query select false, 0::bigint, 0::bigint, 'ledger is empty (no genesis block)';
    return;
  end if;
  return query select true, n, null::bigint, null::text;
end;
$$;
revoke all on function public.verify_chain() from public, anon;
grant execute on function public.verify_chain() to authenticated, service_role;

-- Verifies one attendance proof. Only the student, the session's faculty owner or oversight
-- may verify a given record; anyone else gets "not found" (existence is not leaked).
create function public.verify_record(_record_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a public.attendance;
  b public.ledger_blocks;
  prior text;
  checks jsonb;
  uid uuid := auth.uid();
begin
  select * into a from public.attendance where record_hash = lower(btrim(coalesce(_record_hash, '')));
  -- coalesce: a NULL comparison must never count as authorised.
  if not found or not coalesce(
       a.student_id = public.my_student_id() or a.teacher_id = uid or public.is_oversight()
       or auth.role() = 'service_role', false) then
    return jsonb_build_object('valid', false, 'found', false, 'message', 'No record with this hash is visible to you.');
  end if;
  select * into b from public.ledger_blocks where block_index = a.ledger_index;
  select x.record_hash into prior from public.attendance x where x.block_no < a.block_no order by x.block_no desc limit 1;
  checks := jsonb_build_object(
    'record_hash', a.record_hash = private.attendance_record_hash(a.block_no, a.prev_hash, a.session_id, a.enrollment_no, a.marked_at),
    'prev_link', a.prev_hash = coalesce(prior, repeat('0', 64)),
    'ledger_payload', b.block_type = 'checkin'
                      and b.payload ->> 'record_hash' = a.record_hash
                      and b.payload ->> 'session_id' = a.session_id::text
                      and (b.payload ->> 'block_no')::bigint = a.block_no
                      and b.payload ->> 'marked_at' = private.canonical_ts(a.marked_at)
                      and b.payload ->> 'enrollment_hash' = private.enrollment_hash(a.enrollment_no),
    'payload_hash', b.payload_hash = private.sha256_hex(private.canonical_json(b.payload)),
    'block_hash', b.block_hash = private.block_hash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash)
  );
  return jsonb_build_object(
    'valid', not exists (select 1 from jsonb_each(checks) c where c.value = 'false'::jsonb),
    'found', true,
    'checks', checks,
    'record', jsonb_build_object(
      'student_name', a.student_name, 'enrollment_no', a.enrollment_no, 'marked_at', a.marked_at,
      'canonical_marked_at', private.canonical_ts(a.marked_at), 'session_id', a.session_id,
      'block_no', a.block_no, 'prev_hash', a.prev_hash, 'record_hash', a.record_hash,
      'ledger_index', a.ledger_index, 'block_hash', b.block_hash,
      'subject_code', b.payload ->> 'subject_code')
  );
end;
$$;
revoke all on function public.verify_record(text) from public, anon;
grant execute on function public.verify_record(text) to authenticated, service_role;

-- Sanitised explorer: everyone signed in sees hashes/types/roles (enough to recompute links);
-- payloads and signer ids only for coordinators/deans.
create function public.ledger_explorer(_before bigint default null, _limit integer default 50)
returns table (
  block_index bigint,
  ts timestamptz,
  block_type text,
  payload_hash text,
  previous_hash text,
  block_hash text,
  signer_role text,
  payload jsonb,
  signer_user_id uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash, b.block_hash, b.signer_role,
         case when public.is_oversight() then b.payload end,
         case when public.is_oversight() then b.signer_user_id end
  from public.ledger_blocks b
  where _before is null or b.block_index < _before
  order by b.block_index desc
  limit least(greatest(coalesce(_limit, 50), 1), 200)
$$;
revoke all on function public.ledger_explorer(bigint, integer) from public, anon;
grant execute on function public.ledger_explorer(bigint, integer) to authenticated;

-- Rows for a session export, with effective status; RLS of the caller applies.
create function public.session_export(_session_id uuid)
returns table (
  attendance_id uuid,
  student_name text,
  enrollment_no text,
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
  select e.id, e.student_name, e.enrollment_no, sub.name, sub.code, e.marked_at,
         to_char(e.marked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
         e.gps_lat, e.gps_lng, e.effective_status, e.record_hash, e.prev_hash, e.block_no, e.ledger_index
  from public.effective_attendance e
  join public.subjects sub on sub.id = e.subject_id
  where e.session_id = _session_id
  order by e.marked_at, e.block_no
$$;
revoke all on function public.session_export(uuid) from public, anon;
grant execute on function public.session_export(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: postgres_changes respects RLS of the subscriber. Sessions carry no secrets.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.attendance, public.sessions, public.rebind_requests, public.role_requests;
  else
    raise notice 'Publication supabase_realtime not found; enable Realtime for attendance, sessions, rebind_requests and role_requests in the dashboard.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privilege audit: fail the migration if any public function is executable by anon or
-- authenticated beyond this explicit allowlist (catches Supabase default grants).
-- ---------------------------------------------------------------------------
do $$
declare
  anon_allowed text[] := array['checkin_info'];
  auth_allowed text[] := array[
    'has_role', 'is_oversight', 'my_student_id', 'teaches_subject', 'enrolled_in', 'teaches_student',
    'update_settings', 'request_staff_access', 'decide_role_request', 'checkin_info',
    'finalize_expired_sessions', 'start_session', 'end_session', 'approve_session', 'ratify_session', 'qr_state',
    'session_summaries', 'session_absentees', 'create_subject_activation_code', 'revoke_subject_activation_code',
    'join_subject_with_code', 'update_my_profile', 'issue_student_reset_code', 'import_roster', 'decide_rebind',
    'my_student_context', 'my_subject_stats', 'verify_chain', 'verify_record', 'ledger_explorer', 'session_export'
  ];
  f record;
begin
  for f in
    select p.oid, p.proname, p.oid::regprocedure::text as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
  loop
    if has_function_privilege('anon', f.oid, 'EXECUTE') and not f.proname = any (anon_allowed) then
      execute format('revoke execute on function %s from public, anon', f.sig);
    end if;
    if has_function_privilege('authenticated', f.oid, 'EXECUTE') and not f.proname = any (auth_allowed) then
      execute format('revoke execute on function %s from public, authenticated', f.sig);
    end if;
  end loop;
  -- Tables: anon gets nothing; service_role only reads (every write goes through the
  -- workflow functions above, which run as the owner).
  revoke all on all tables in schema public from anon;
  revoke all on all sequences in schema public from anon;
  revoke insert, update, delete, truncate, references, trigger on all tables in schema public from service_role;
end;
$$;
