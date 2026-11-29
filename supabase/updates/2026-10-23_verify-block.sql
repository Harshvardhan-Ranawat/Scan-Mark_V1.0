-- Run ONCE in the Supabase SQL Editor (project already has migrations 1-13).
-- Migration 14: verify a single ledger block by its block hash.

-- ScanMark 14 — verify a single ledger block by its block hash.
-- Recomputes the block's payload and block hashes, checks the links to the previous and next
-- blocks, and for a check-in block also checks the attendance record it anchors. Staff may
-- verify any block; a student only the check-in blocks of their own attendance. Results never
-- include payloads or other students' details.

create function public.verify_block(_block_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  h text := lower(btrim(coalesce(_block_hash, '')));
  b public.ledger_blocks;
  prev_block public.ledger_blocks;
  next_block public.ledger_blocks;
  a public.attendance;
  checks jsonb;
begin
  select * into b from public.ledger_blocks where block_hash = h;
  if found and b.block_type = 'checkin' then
    select * into a from public.attendance where ledger_index = b.block_index;
  end if;
  if b.block_index is null or not coalesce(
       public.is_staff()
       or (a.id is not null and a.student_id = public.my_student_id())
       or auth.role() = 'service_role', false) then
    return jsonb_build_object('valid', false, 'found', false, 'message', 'No ledger block with this hash is visible to you.');
  end if;

  select * into prev_block from public.ledger_blocks where block_index = b.block_index - 1;
  select * into next_block from public.ledger_blocks where block_index = b.block_index + 1;

  checks := jsonb_build_object(
    'payload_hash', b.payload_hash = private.sha256_hex(private.canonical_json(b.payload)),
    'block_hash', b.block_hash = private.block_hash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash),
    'prev_link', case when b.block_index = 0 then b.previous_hash = repeat('0', 64)
                      else prev_block.block_hash is not null and b.previous_hash = prev_block.block_hash end,
    'next_link', next_block.block_index is null or next_block.previous_hash = b.block_hash
  );
  if b.block_type = 'checkin' then
    checks := checks || jsonb_build_object(
      'attendance_record',
      a.id is not null
        and a.record_hash = b.payload ->> 'record_hash'
        and a.record_hash = private.attendance_record_hash(a.block_no, a.prev_hash, a.session_id, a.enrollment_no, a.marked_at)
    );
  end if;

  return jsonb_build_object(
    'valid', not exists (select 1 from jsonb_each(checks) c where c.value = 'false'::jsonb),
    'found', true,
    'checks', checks,
    'block', jsonb_build_object(
      'block_index', b.block_index,
      'block_type', b.block_type,
      'ts', b.ts,
      'signer_role', b.signer_role,
      'block_hash', b.block_hash,
      'previous_hash', b.previous_hash,
      'payload_hash', b.payload_hash,
      'is_latest', next_block.block_index is null
    ),
    -- The record hash lets the user verify the attendance record itself (own records only for students).
    'record_hash', case when a.id is not null then a.record_hash end
  );
end;
$$;
revoke all on function public.verify_block(text) from public, anon;
grant execute on function public.verify_block(text) to authenticated, service_role;
