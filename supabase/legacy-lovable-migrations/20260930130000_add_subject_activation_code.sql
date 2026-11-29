-- Add activation_code column to public.subjects
alter table public.subjects add column if not exists activation_code text;

-- Backfill any existing subjects without activation code
update public.subjects 
set activation_code = upper(coalesce(code, 'SUB')) || '-' || substr(id::text, 1, 4) 
where activation_code is null or activation_code = '';

-- Create helper function for student check-in details with student profile
create or replace function public.student_checkin_details(_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare 
  s record; 
  sub record; 
  st record;
begin
  select * into s from public.sessions where id = _session_id;
  if not found then return null; end if;
  
  select * into sub from public.subjects where id = s.subject_id;
  
  if auth.uid() is not null then
    select * into st from public.students where user_id = auth.uid();
  end if;

  return jsonb_build_object(
    'subject_name', sub.name,
    'subject_code', sub.code,
    'open', (s.status = 'open' and now() < s.expires_at),
    'student_name', coalesce(st.name, null),
    'enrollment_no', coalesce(st.enrollment_no, null),
    'course', coalesce(st.course, null),
    'semester', coalesce(st.semester, null)
  );
end $$;

grant execute on function public.student_checkin_details(uuid) to anon, authenticated;
