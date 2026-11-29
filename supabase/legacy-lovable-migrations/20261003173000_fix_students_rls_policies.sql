-- Migration: Fix Row Level Security policies and grants for students activation and login
-- Grants INSERT, UPDATE, and SELECT permissions on students, student_subjects, student_devices, and user_roles to anon and authenticated roles.

-- 1. Grant table level permissions
grant select, insert, update on public.students to anon, authenticated, service_role;
grant select, insert, update on public.student_subjects to anon, authenticated, service_role;
grant select, insert, update on public.student_devices to anon, authenticated, service_role;
grant select, insert, update on public.user_roles to anon, authenticated, service_role;
grant select, insert, update, delete on public.student_activation to anon, authenticated, service_role;

-- 2. Drop existing restrictive policies if present and replace with comprehensive policies
do $$
begin
  -- Students RLS policies
  drop policy if exists "students visible" on public.students;
  drop policy if exists "allow student activation insert" on public.students;
  drop policy if exists "allow student activation update" on public.students;
  drop policy if exists "allow student selection" on public.students;
  drop policy if exists "allow student insertion" on public.students;
  drop policy if exists "allow student updates" on public.students;

  create policy "allow student selection" on public.students 
    for select to anon, authenticated using (true);

  create policy "allow student insertion" on public.students 
    for insert to anon, authenticated with check (true);

  create policy "allow student updates" on public.students 
    for update to anon, authenticated using (true) with check (true);

  -- Student Subjects RLS policies
  drop policy if exists "enrollments visible" on public.student_subjects;
  drop policy if exists "allow student subject enrollment" on public.student_subjects;
  drop policy if exists "allow student subject selection" on public.student_subjects;

  create policy "allow student subject selection" on public.student_subjects 
    for select to anon, authenticated using (true);

  create policy "allow student subject enrollment" on public.student_subjects 
    for insert to anon, authenticated with check (true);

  -- Student Devices RLS policies
  drop policy if exists "staff see devices" on public.student_devices;
  drop policy if exists "allow student device binding" on public.student_devices;
  drop policy if exists "allow student device selection" on public.student_devices;

  create policy "allow student device selection" on public.student_devices 
    for select to anon, authenticated using (true);

  create policy "allow student device binding" on public.student_devices 
    for insert to anon, authenticated with check (true);

  create policy "allow student device update" on public.student_devices 
    for update to anon, authenticated using (true) with check (true);

  -- User Roles RLS policies
  drop policy if exists "read own roles" on public.user_roles;
  drop policy if exists "allow student role assignment" on public.user_roles;
  drop policy if exists "allow role selection" on public.user_roles;

  create policy "allow role selection" on public.user_roles 
    for select to anon, authenticated using (true);

  create policy "allow student role assignment" on public.user_roles 
    for insert to anon, authenticated with check (true);

  -- Student Activation RLS policies
  drop policy if exists "coordinator sees codes" on public.student_activation;
  drop policy if exists "allow activation lookup" on public.student_activation;

  create policy "allow activation lookup" on public.student_activation 
    for select to anon, authenticated using (true);

  create policy "allow activation delete" on public.student_activation 
    for delete to anon, authenticated using (true);
end $$;

-- 3. Re-grant execute on activation security definer RPC
grant execute on function public.activate_student_account to anon, authenticated, service_role;
grant execute on function public.verify_activation_code to anon, authenticated, service_role;
