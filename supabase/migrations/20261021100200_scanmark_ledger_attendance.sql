-- ScanMark bootstrap 3/6 — hash-chained ledger and immutable attendance.
--
-- block_hash  = SHA256(block_index | ts_utc | block_type | payload_hash | previous_hash)
-- payload_hash = SHA256(private.canonical_json(payload))
-- record_hash = SHA256(block_no | prev_hash | session_id | enrollment_no | marked_at_utc)
-- Timestamps in hash inputs use private.canonical_ts (YYYY-MM-DDTHH:MM:SS.USZ).
--
-- This is a tamper-EVIDENT audit chain inside PostgreSQL, not an independently operated
-- blockchain: a database administrator can still rewrite data, but recomputation exposes it.

create table public.ledger_blocks (
  block_index bigint primary key check (block_index >= 0),
  ts timestamptz not null,
  block_type text not null check (block_type in (
    'genesis', 'checkin', 'session_finalized', 'session_approved', 'session_ratified',
    'roster_enrolled', 'device_rebound', 'correction', 'revocation'
  )),
  payload jsonb not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  previous_hash text not null check (previous_hash ~ '^[0-9a-f]{64}$'),
  block_hash text not null unique check (block_hash ~ '^[0-9a-f]{64}$'),
  signer_user_id uuid,
  signer_role text not null check (signer_role in ('system', 'student', 'faculty', 'coordinator', 'dean'))
);
create index ledger_blocks_type_idx on public.ledger_blocks (block_type, block_index desc);

create trigger ledger_blocks_append_only before update or delete on public.ledger_blocks
  for each row execute function private.reject_mutation();
create trigger ledger_blocks_no_truncate before truncate on public.ledger_blocks
  for each statement execute function private.reject_mutation();

-- Raw blocks (including payloads and signer ids) are for coordinators/deans only; everyone
-- else uses public.ledger_explorer(), which returns a sanitised projection.
revoke all on public.ledger_blocks from anon, authenticated;
grant select on public.ledger_blocks to authenticated, service_role;
alter table public.ledger_blocks enable row level security;
create policy "oversight reads raw ledger" on public.ledger_blocks for select to authenticated
  using (public.is_oversight());

create function private.block_hash(_index bigint, _ts timestamptz, _type text, _payload_hash text, _previous_hash text)
returns text
language sql
stable
set search_path = ''
as $$
  select private.sha256_hex(_index::text || '|' || private.canonical_ts(_ts) || '|' || _type || '|' || _payload_hash || '|' || _previous_hash)
$$;

-- The single append boundary. Not executable through the API; only workflow functions
-- (running as the owner) call it. Signer identity is supplied by those functions from
-- verified context (auth.uid() or the server-verified user id), never by a browser.
create function private.append_block(_type text, _payload jsonb, _signer uuid, _signer_role text)
returns public.ledger_blocks
language plpgsql
volatile
set search_path = ''
as $$
declare
  head public.ledger_blocks;
  blk public.ledger_blocks;
  t timestamptz;
begin
  perform private.lock_ledger();
  select * into head from public.ledger_blocks b order by b.block_index desc limit 1;
  if head.block_index is null and _type <> 'genesis' then
    raise exception 'Ledger has no genesis block';
  end if;
  if head.block_index is not null and _type = 'genesis' then
    raise exception 'Genesis block already exists';
  end if;
  t := private.clock();
  if head.ts is not null and t <= head.ts then
    t := head.ts + interval '1 microsecond';
  end if;
  blk.block_index := coalesce(head.block_index + 1, 0);
  blk.ts := t;
  blk.block_type := _type;
  blk.payload := _payload;
  blk.payload_hash := private.sha256_hex(private.canonical_json(_payload));
  blk.previous_hash := coalesce(head.block_hash, repeat('0', 64));
  blk.block_hash := private.block_hash(blk.block_index, blk.ts, blk.block_type, blk.payload_hash, blk.previous_hash);
  blk.signer_user_id := _signer;
  blk.signer_role := _signer_role;
  insert into public.ledger_blocks values (blk.*);
  return blk;
end;
$$;
revoke all on function private.append_block(text, jsonb, uuid, text) from public;

select private.append_block(
  'genesis',
  jsonb_build_object('app', 'ScanMark', 'schema_version', 1, 'hash', 'sha256', 'qr_period_seconds', 7),
  null,
  'system'
);

-- ---------------------------------------------------------------------------
-- Attendance (immutable). Name/enrolment are historical snapshots at check-in time.
-- ---------------------------------------------------------------------------
create sequence private.attendance_block_seq as bigint start with 1 minvalue 1;

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions (id) on delete restrict,
  subject_id uuid not null references public.subjects (id) on delete restrict,
  teacher_id uuid not null,
  student_id uuid not null references public.students (id) on delete restrict,
  enrollment_no text not null,
  student_name text not null,
  marked_at timestamptz not null,
  block_no bigint not null unique,
  record_hash text not null unique check (record_hash ~ '^[0-9a-f]{64}$'),
  prev_hash text not null check (prev_hash ~ '^[0-9a-f]{64}$'),
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  ledger_index bigint not null unique references public.ledger_blocks (block_index),
  gps_lat numeric(7, 4) check (gps_lat is null or gps_lat between -90 and 90),
  gps_lng numeric(8, 4) check (gps_lng is null or gps_lng between -180 and 180),
  gps_accuracy_m numeric(9, 1) check (gps_accuracy_m is null or gps_accuracy_m >= 0),
  check ((gps_lat is null) = (gps_lng is null)),
  unique (session_id, student_id),
  unique (session_id, enrollment_no)
);
create index attendance_student_idx on public.attendance (student_id, marked_at desc);
create index attendance_subject_idx on public.attendance (subject_id);

create trigger attendance_append_only before update or delete on public.attendance
  for each row execute function private.reject_mutation();
create trigger attendance_no_truncate before truncate on public.attendance
  for each statement execute function private.reject_mutation();

revoke all on public.attendance from anon, authenticated;
grant select (
  id, session_id, subject_id, teacher_id, student_id, enrollment_no, student_name, marked_at,
  block_no, record_hash, prev_hash, ledger_index, gps_lat, gps_lng, gps_accuracy_m
) on public.attendance to authenticated;
grant select on public.attendance to service_role;
alter table public.attendance enable row level security;

create policy "students read own attendance" on public.attendance for select to authenticated
  using (student_id = public.my_student_id());
create policy "faculty read attendance of own sessions" on public.attendance for select to authenticated
  using (teacher_id = (select auth.uid()));
create policy "oversight reads attendance" on public.attendance for select to authenticated
  using (public.is_oversight());

create function private.attendance_record_hash(_block_no bigint, _prev_hash text, _session_id uuid, _enrollment_no text, _marked_at timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select private.sha256_hex(_block_no::text || '|' || _prev_hash || '|' || _session_id::text || '|' || _enrollment_no || '|' || private.canonical_ts(_marked_at))
$$;

-- Effective attendance: the one query used by receipts, live views, totals, exports and
-- post-finalisation views. Original rows are immutable; a future append-only corrections
-- table would be folded in here without touching attendance.
create view public.effective_attendance
with (security_invoker = true)
as
select
  a.id,
  a.session_id,
  a.subject_id,
  a.teacher_id,
  a.student_id,
  a.enrollment_no,
  a.student_name,
  a.marked_at,
  a.block_no,
  a.record_hash,
  a.prev_hash,
  a.ledger_index,
  a.gps_lat,
  a.gps_lng,
  a.gps_accuracy_m,
  'present'::text as effective_status
from public.attendance a;
revoke all on public.effective_attendance from anon, authenticated;
grant select on public.effective_attendance to authenticated, service_role;
