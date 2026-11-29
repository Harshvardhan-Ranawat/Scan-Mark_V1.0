create or replace function public.claim_attendance(_session_id uuid, _token text)
returns text language plpgsql stable security definer set search_path = public as $$
declare s record; w bigint;
begin
  select * into s from public.sessions where id = _session_id;
  if not found or not s.active then raise exception 'This attendance session is closed'; end if;
  w := floor(extract(epoch from now())/10)::bigint;
  if coalesce(_token,'') not in (public._token_for(s.secret, s.id, w), public._token_for(s.secret, s.id, w-1)) then
    raise exception 'QR code expired. Please scan the latest code.';
  end if;
  return w::text || '.' || public._token_for(s.secret || ':claim', s.id, w);
end $$;
grant execute on function public.claim_attendance(uuid, text) to anon, authenticated;

create or replace function public.mark_attendance(_session_id uuid, _token text, _enrollment text, _name text)
returns timestamptz language plpgsql volatile security definer set search_path = public as $$
declare s record; w bigint; cw bigint; ts timestamptz;
begin
  if length(trim(coalesce(_enrollment,''))) not between 1 and 40 then raise exception 'Invalid enrollment number'; end if;
  if length(trim(coalesce(_name,''))) not between 1 and 100 then raise exception 'Invalid name'; end if;
  select * into s from public.sessions where id = _session_id;
  if not found or not s.active then raise exception 'This attendance session is closed'; end if;
  w := floor(extract(epoch from now())/10)::bigint;
  begin cw := split_part(_token, '.', 1)::bigint; exception when others then cw := null; end;
  if cw is null or w - cw > 12 or cw > w or split_part(_token,'.',2) <> public._token_for(s.secret || ':claim', s.id, cw) then
    raise exception 'Your check-in window expired. Please scan the latest QR code again.';
  end if;
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name)
  values (s.id, s.subject_id, s.teacher_id, upper(trim(_enrollment)), trim(_name))
  on conflict (session_id, enrollment_no) do nothing
  returning marked_at into ts;
  if ts is null then raise exception 'Attendance already marked for this enrollment number'; end if;
  return ts;
end $$;