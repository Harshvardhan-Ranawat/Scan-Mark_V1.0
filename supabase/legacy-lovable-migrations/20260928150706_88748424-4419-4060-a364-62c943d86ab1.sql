revoke execute on function public.has_role(uuid, public.app_role), public.my_student_id(), public.faculty_sees_student(uuid),
  public.ensure_staff_role(), public.start_session(uuid, int), public.qr_state(uuid), public.check_in(uuid, text),
  public.verify_record(bigint), public.import_roster(jsonb), public.checkin_info(uuid), public.claim_checkin(uuid, text) from public, anon;
grant execute on function public.has_role(uuid, public.app_role), public.my_student_id(), public.faculty_sees_student(uuid),
  public.ensure_staff_role(), public.start_session(uuid, int), public.qr_state(uuid), public.check_in(uuid, text),
  public.verify_record(bigint), public.import_roster(jsonb), public.checkin_info(uuid), public.claim_checkin(uuid, text) to authenticated;
grant execute on function public.checkin_info(uuid), public.claim_checkin(uuid, text) to anon;
insert into public.user_roles(user_id, role) values
 ('46a7d905-1878-442a-9a3a-ca25bb23a998','faculty'),('46a7d905-1878-442a-9a3a-ca25bb23a998','coordinator'),('46a7d905-1878-442a-9a3a-ca25bb23a998','dean')
on conflict do nothing;