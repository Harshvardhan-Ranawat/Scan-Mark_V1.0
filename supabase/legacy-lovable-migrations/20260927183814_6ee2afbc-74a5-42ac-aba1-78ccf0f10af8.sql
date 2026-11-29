create extension if not exists pgcrypto with schema extensions;

create table public.subjects (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null default auth.uid(),
  name text not null,
  code text,
  created_at timestamptz not null default now()
);
grant select, insert, update, delete on public.subjects to authenticated;
grant all on public.subjects to service_role;
alter table public.subjects enable row level security;
create policy "own subjects" on public.subjects for all to authenticated
  using (teacher_id = auth.uid()) with check (teacher_id = auth.uid());

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects(id) on delete cascade,
  teacher_id uuid not null default auth.uid(),
  secret text not null default encode(extensions.gen_random_bytes(24),'hex'),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
grant select, insert, update, delete on public.sessions to authenticated;
grant all on public.sessions to service_role;
alter table public.sessions enable row level security;
create policy "own sessions" on public.sessions for all to authenticated
  using (teacher_id = auth.uid()) with check (teacher_id = auth.uid());

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  subject_id uuid not null references public.subjects(id) on delete cascade,
  teacher_id uuid not null,
  enrollment_no text not null,
  student_name text not null,
  marked_at timestamptz not null default now(),
  unique (session_id, enrollment_no)
);
grant select, delete on public.attendance to authenticated;
grant all on public.attendance to service_role;
alter table public.attendance enable row level security;
create policy "teacher reads attendance" on public.attendance for select to authenticated using (teacher_id = auth.uid());
create policy "teacher deletes attendance" on public.attendance for delete to authenticated using (teacher_id = auth.uid());
alter publication supabase_realtime add table public.attendance;

create or replace function public._token_for(_secret text, _sid uuid, _win bigint)
returns text language sql immutable set search_path = public, extensions as $$
  select substr(encode(extensions.hmac(_sid::text || ':' || _win::text, _secret, 'sha256'),'hex'),1,20)
$$;
revoke all on function public._token_for(text, uuid, bigint) from public, anon, authenticated;

create or replace function public.current_qr_token(_session_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare s record;
begin
  select * into s from public.sessions where id = _session_id and teacher_id = auth.uid() and active;
  if not found then raise exception 'Session not found'; end if;
  return public._token_for(s.secret, s.id, floor(extract(epoch from now())/10)::bigint);
end $$;
grant execute on function public.current_qr_token(uuid) to authenticated;

create or replace function public.session_info(_session_id uuid)
returns table(subject_name text, subject_code text, active boolean)
language sql stable security definer set search_path = public as $$
  select sub.name, sub.code, s.active from public.sessions s join public.subjects sub on sub.id = s.subject_id where s.id = _session_id
$$;
grant execute on function public.session_info(uuid) to anon, authenticated;

create or replace function public.mark_attendance(_session_id uuid, _token text, _enrollment text, _name text)
returns timestamptz language plpgsql volatile security definer set search_path = public as $$
declare s record; w bigint; ts timestamptz;
begin
  if length(trim(coalesce(_enrollment,''))) not between 1 and 40 then raise exception 'Invalid enrollment number'; end if;
  if length(trim(coalesce(_name,''))) not between 1 and 100 then raise exception 'Invalid name'; end if;
  select * into s from public.sessions where id = _session_id;
  if not found or not s.active then raise exception 'This attendance session is closed'; end if;
  w := floor(extract(epoch from now())/10)::bigint;
  if _token not in (public._token_for(s.secret, s.id, w), public._token_for(s.secret, s.id, w-1)) then
    raise exception 'QR code expired. Please scan the latest code.';
  end if;
  insert into public.attendance(session_id, subject_id, teacher_id, enrollment_no, student_name)
  values (s.id, s.subject_id, s.teacher_id, upper(trim(_enrollment)), trim(_name))
  on conflict (session_id, enrollment_no) do nothing
  returning marked_at into ts;
  if ts is null then raise exception 'Attendance already marked for this enrollment number'; end if;
  return ts;
end $$;
grant execute on function public.mark_attendance(uuid, text, text, text) to anon, authenticated;