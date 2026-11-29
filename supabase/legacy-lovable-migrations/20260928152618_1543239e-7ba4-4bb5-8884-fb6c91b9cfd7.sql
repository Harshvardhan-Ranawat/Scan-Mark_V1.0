create table public.role_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique,
  email text,
  requested_role public.app_role not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
grant select on public.role_requests to authenticated;
grant all on public.role_requests to service_role;
alter table public.role_requests enable row level security;
create policy "see role requests" on public.role_requests for select to authenticated
  using (user_id = auth.uid() or public.has_role(auth.uid(), 'dean'));

create or replace function public.ensure_staff_role()
returns void language plpgsql security definer set search_path = public as $$
declare _req text; _email text;
begin
  if auth.uid() is null then return; end if;
  if exists (select 1 from public.user_roles where user_id = auth.uid()) then return; end if;
  if exists (select 1 from public.role_requests where user_id = auth.uid()) then return; end if;
  select raw_user_meta_data->>'requested_role', email into _req, _email from auth.users where id = auth.uid();
  if _req in ('coordinator','dean') then
    insert into public.role_requests(user_id, email, requested_role) values (auth.uid(), _email, _req::public.app_role);
  else
    insert into public.user_roles(user_id, role) values (auth.uid(), 'faculty');
  end if;
end $$;

create or replace function public.decide_role_request(_id uuid, _approve boolean)
returns void language plpgsql security definer set search_path = public as $$
declare r public.role_requests;
begin
  if not public.has_role(auth.uid(), 'dean') then raise exception 'Only the dean can approve role requests'; end if;
  select * into r from public.role_requests where id = _id for update;
  if r.id is null or r.status <> 'pending' then raise exception 'Request not pending'; end if;
  update public.role_requests set status = case when _approve then 'approved' else 'rejected' end,
    decided_by = auth.uid(), decided_at = now() where id = _id;
  if _approve then
    insert into public.user_roles(user_id, role) values (r.user_id, r.requested_role) on conflict do nothing;
  end if;
end $$;
revoke execute on function public.decide_role_request(uuid, boolean) from public, anon;
grant execute on function public.decide_role_request(uuid, boolean) to authenticated;