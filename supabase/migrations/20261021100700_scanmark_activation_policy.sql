-- ScanMark 8 — anti-proxy activation policy.
-- A browser cannot reveal a phone's hardware identity, so the same phone can hold several
-- browser "devices". The effective control is at account creation: by default only the
-- personal, single-use roster code issued by a coordinator can activate an account. Shared
-- class codes then only let already-activated students join a subject. A dean may re-enable
-- class-code self-registration (e.g. for students not on any roster).

alter table public.app_settings
  add column allow_class_code_activation boolean not null default false;

create or replace function private.resolve_activation(_enrollment text, _code text, _lock boolean)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  enr text := private.normalize_enrollment(_enrollment);
  h text := private.code_hash(_code);
  st public.students;
  act public.student_activation;
  sc public.subject_activation_codes;
  t timestamptz := private.clock();
begin
  if not private.valid_enrollment(enr) then
    return private.reject('invalid_enrollment', 'Enter your enrollment number exactly as issued (3–40 letters, digits, / . _ -).');
  end if;
  if _lock then
    select * into st from public.students where enrollment_no = enr for update;
  else
    select * into st from public.students where enrollment_no = enr;
  end if;
  if _lock then
    select * into act from public.student_activation where code_hash = h and purpose = 'activate' for update;
  else
    select * into act from public.student_activation where code_hash = h and purpose = 'activate';
  end if;
  if act.id is not null then
    if st.id is null or act.student_id <> st.id then
      return private.reject('invalid_code', 'The activation code or enrollment number is not correct.');
    end if;
    if act.used_at is not null then
      return private.reject('code_used', 'This activation code has already been used.');
    end if;
    if act.revoked_at is not null then
      return private.reject('code_revoked', 'This activation code has been replaced. Ask your coordinator for the current one.');
    end if;
    if act.expires_at <= t then
      return private.reject('code_expired', 'This activation code has expired. Ask your coordinator for a new one.');
    end if;
    return jsonb_build_object('ok', true, 'kind', 'roster', 'student_id', st.id, 'activation_id', act.id, 'enrollment_no', enr);
  end if;

  if _lock then
    select * into sc from public.subject_activation_codes where code_hash = h for share;
  else
    select * into sc from public.subject_activation_codes where code_hash = h;
  end if;
  if sc.id is not null then
    -- Anti-proxy policy: shared class codes cannot create accounts unless a dean allows it.
    if not (select s.allow_class_code_activation from public.app_settings s where s.id) then
      return private.reject('class_code_not_allowed',
        'Class codes cannot activate new accounts. Use the personal activation code from your program coordinator.');
    end if;
    if sc.revoked_at is not null then
      return private.reject('code_revoked', 'This class code has been revoked. Ask your teacher for the current one.');
    end if;
    if sc.expires_at <= t then
      return private.reject('code_expired', 'This class code has expired. Ask your teacher for a new one.');
    end if;
    -- Activation status is only revealed to someone holding a valid code.
    if st.id is not null and st.user_id is not null then
      return private.reject('already_activated', 'This enrollment number is already activated. Sign in instead.');
    end if;
    -- A roster-imported student must use the personal code issued for that enrollment, so a
    -- shared class code cannot be used to claim someone else's roster entry.
    if st.id is not null and exists (
      select 1 from public.student_activation a
      where a.student_id = st.id and a.purpose = 'activate' and a.used_at is null and a.revoked_at is null and a.expires_at > t
    ) then
      return private.reject('roster_code_required', 'Your coordinator issued you a personal activation code. Use that code instead.');
    end if;
    return jsonb_build_object('ok', true, 'kind', 'subject', 'student_id', st.id, 'subject_code_id', sc.id,
                              'subject_ref', sc.subject_id, 'enrollment_no', enr);
  end if;

  return private.reject('invalid_code', 'The activation code or enrollment number is not correct.');
end;
$$;

create function public.set_class_code_activation(_allowed boolean)
returns public.app_settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  result public.app_settings;
begin
  if uid is null or not public.has_role(uid, 'dean') then
    raise exception 'Only a dean can change settings' using errcode = '42501';
  end if;
  update public.app_settings
    set allow_class_code_activation = coalesce(_allowed, false), updated_at = now(), updated_by = uid
    where id
    returning * into result;
  return result;
end;
$$;
revoke all on function public.set_class_code_activation(boolean) from public, anon;
grant execute on function public.set_class_code_activation(boolean) to authenticated;
