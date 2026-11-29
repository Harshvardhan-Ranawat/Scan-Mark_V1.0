-- ScanMark FACTORY RESET — deletes ALL application data (students, staff roles, subjects,
-- sessions, attendance, ledger). Keeps the schema and app_settings. For test projects only.
-- Supabase SQL Editor -> New query -> paste -> Run. Student Auth logins are removed separately
-- (Authentication -> Users), since they live in Supabase Auth, not in these tables.
begin;

-- The append-only guards must be lifted for the reset and are restored before commit.
alter table public.attendance disable trigger attendance_append_only;
alter table public.attendance disable trigger attendance_no_truncate;
alter table public.ledger_blocks disable trigger ledger_blocks_append_only;
alter table public.ledger_blocks disable trigger ledger_blocks_no_truncate;
alter table public.session_roster disable trigger session_roster_append_only;
alter table public.session_roster disable trigger session_roster_no_truncate;

truncate table
  public.attendance,
  public.session_roster,
  public.device_flags,
  public.rebind_requests,
  public.student_devices,
  public.student_activation,
  public.student_subjects,
  public.subject_activation_codes,
  private.session_secrets,
  public.sessions,
  public.students,
  public.subjects,
  public.ledger_blocks,
  public.user_roles,
  public.role_requests,
  private.rate_limits;

alter table public.attendance enable trigger attendance_append_only;
alter table public.attendance enable trigger attendance_no_truncate;
alter table public.ledger_blocks enable trigger ledger_blocks_append_only;
alter table public.ledger_blocks enable trigger ledger_blocks_no_truncate;
alter table public.session_roster enable trigger session_roster_append_only;
alter table public.session_roster enable trigger session_roster_no_truncate;

alter sequence private.attendance_block_seq restart with 1;

select private.append_block(
  'genesis',
  jsonb_build_object('app', 'ScanMark', 'schema_version', 1, 'hash', 'sha256', 'qr_period_seconds', 7),
  null,
  'system'
);

commit;

-- Expected after running: one genesis block and an empty, valid chain.
select * from public.verify_chain();
