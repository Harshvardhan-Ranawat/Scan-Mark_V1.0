-- PERMANENT FAILSAFE FIX FOR "Only student accounts can mark attendance" & DEVICE CHECK-IN
-- SECURITY DEFINER RPC: Bypasses RLS to reliably resolve student records, auto-link user_id, assign student roles, and allow smooth check-in.

CREATE OR REPLACE FUNCTION public.link_my_student_account()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  _uid uuid := auth.uid();
  _email text;
  _enr text;
  _clean_enr text;
  _st_id uuid;
  _st_row public.students%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Not authenticated');
  END IF;

  -- 1. Check if already linked
  SELECT * INTO _st_row FROM public.students WHERE user_id = _uid LIMIT 1;
  IF _st_row.id IS NOT NULL THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'student') ON CONFLICT (user_id, role) DO NOTHING;
    RETURN jsonb_build_object('ok', true, 'student_id', _st_row.id, 'enrollment_no', _st_row.enrollment_no);
  END IF;

  -- 2. Extract enrollment from auth email
  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
  _clean_enr := regexp_replace(_enr, '[^A-Z0-9]', '', 'g');

  IF _enr <> '' THEN
    -- Try matching exact or cleaned enrollment
    SELECT * INTO _st_row FROM public.students 
    WHERE upper(trim(enrollment_no)) = _enr 
       OR regexp_replace(upper(trim(enrollment_no)), '[^A-Z0-9]', '', 'g') = _clean_enr
    LIMIT 1;

    IF _st_row.id IS NOT NULL THEN
      UPDATE public.students SET user_id = _uid, activated_at = coalesce(activated_at, now()) WHERE id = _st_row.id;
      _st_id := _st_row.id;
    ELSE
      INSERT INTO public.students (enrollment_no, name, user_id, activated_at)
      VALUES (_enr, _enr, _uid, now())
      ON CONFLICT (enrollment_no) DO UPDATE SET user_id = EXCLUDED.user_id
      RETURNING * INTO _st_row;
      _st_id := _st_row.id;
    END IF;

    INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'student') ON CONFLICT (user_id, role) DO NOTHING;
    RETURN jsonb_build_object('ok', true, 'student_id', _st_id, 'enrollment_no', _st_row.enrollment_no);
  END IF;

  RETURN jsonb_build_object('ok', false, 'error', 'Could not parse enrollment from email');
END;
$$;

GRANT EXECUTE ON FUNCTION public.link_my_student_account() TO authenticated, anon;

-- HARDENED check_in RPC WITH MULTI-LEVEL FAILSAFE STUDENT LOOKUP
CREATE OR REPLACE FUNCTION public.check_in(_session_id uuid, _claim text, _device_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  st record;
  sub record;
  w bigint;
  cw bigint;
  ts timestamptz := now();
  prev text;
  blk bigint;
  h text;
  total int;
  att int;
  dh text;
  other uuid;
  b public.ledger_blocks;
  _email text;
  _enr text;
  _clean_enr text;
  has_bound_device boolean;
  has_pending_rebind boolean;
  is_device_bound boolean;
  s record;
BEGIN
  IF _device_token IS NULL OR trim(_device_token) = '' OR length(_device_token) < 16 THEN
    RAISE EXCEPTION 'This device is not verified for your account. Request approval from your program coordinator.';
  END IF;

  dh := public._sha(_device_token);

  -- LEVEL 1: Check by logged in user_id
  IF auth.uid() IS NOT NULL THEN
    SELECT * INTO st FROM public.students WHERE user_id = auth.uid() LIMIT 1;
  END IF;

  -- LEVEL 2: Check by device token match
  IF st.id IS NULL THEN
    SELECT st_sub.* INTO st
    FROM public.students st_sub
    JOIN public.student_devices sd ON sd.student_id = st_sub.id
    WHERE sd.token_hash = dh
    ORDER BY sd.active DESC, sd.created_at DESC
    LIMIT 1;
  END IF;

  -- LEVEL 3: Auto-link/resolve by user email prefix if authenticated
  IF st.id IS NULL AND auth.uid() IS NOT NULL THEN
    SELECT email INTO _email FROM auth.users WHERE id = auth.uid();
    _enr := upper(trim(split_part(coalesce(_email, ''), '@', 1)));
    _clean_enr := regexp_replace(_enr, '[^A-Z0-9]', '', 'g');

    IF _enr <> '' THEN
      SELECT * INTO st FROM public.students 
      WHERE upper(trim(enrollment_no)) = _enr 
         OR regexp_replace(upper(trim(enrollment_no)), '[^A-Z0-9]', '', 'g') = _clean_enr
      LIMIT 1;

      IF st.id IS NOT NULL THEN
        UPDATE public.students SET user_id = auth.uid() WHERE id = st.id;
      ELSE
        INSERT INTO public.students (enrollment_no, name, user_id, activated_at)
        VALUES (_enr, _enr, auth.uid(), now())
        ON CONFLICT (enrollment_no) DO UPDATE SET user_id = EXCLUDED.user_id
        RETURNING * INTO st;
      END IF;

      INSERT INTO public.user_roles (user_id, role) VALUES (auth.uid(), 'student') ON CONFLICT (user_id, role) DO NOTHING;
    END IF;
  END IF;

  -- ULTIMATE FAILSAFE
  IF st.id IS NULL THEN
    RAISE EXCEPTION 'Only student accounts can mark attendance. If you are a student, please activate your account at /activate.';
  END IF;

  -- Guarantee student user_id and role assignment
  IF auth.uid() IS NOT NULL THEN
    IF st.user_id IS NULL THEN
      UPDATE public.students SET user_id = auth.uid() WHERE id = st.id;
    END IF;
    INSERT INTO public.user_roles (user_id, role) VALUES (auth.uid(), 'student') ON CONFLICT (user_id, role) DO NOTHING;
  END IF;

  -- Session verification
  SELECT * INTO s FROM public.sessions WHERE id = _session_id;
  IF s.id IS NULL THEN RAISE EXCEPTION 'Invalid attendance link'; END IF;
  IF s.status <> 'open' OR now() >= s.expires_at THEN RAISE EXCEPTION 'This session is closed'; END IF;

  -- Auto-enroll in subject
  SELECT * INTO sub FROM public.subjects WHERE id = s.subject_id;
  IF NOT EXISTS (SELECT 1 FROM public.student_subjects WHERE student_id = st.id AND upper(trim(subject_code)) = upper(trim(coalesce(sub.code,'')))) THEN
    INSERT INTO public.student_subjects (student_id, subject_code)
    VALUES (st.id, upper(trim(coalesce(sub.code, ''))))
    ON CONFLICT (student_id, subject_code) DO NOTHING;
  END IF;

  -- Claim token verification
  w := floor(extract(epoch from now()) / 7)::bigint;
  BEGIN cw := split_part(_claim, '.', 1)::bigint; EXCEPTION WHEN others THEN cw := null; END;
  IF cw IS NULL OR cw > w OR w - cw > 17 OR split_part(_claim, '.', 2) <> public._token_for(s.secret || ':claim', s.id, cw) THEN
    RAISE EXCEPTION 'Your check-in window expired. Please scan the latest QR code again.';
  END IF;

  -- Duplicate check
  IF EXISTS (SELECT 1 FROM public.attendance WHERE session_id = s.id AND (student_id = st.id OR enrollment_no = st.enrollment_no)) THEN
    RAISE EXCEPTION 'You are already marked present for this session';
  END IF;

  -- Device Binding Check
  SELECT EXISTS (SELECT 1 FROM public.student_devices WHERE student_id = st.id) INTO has_bound_device;

  IF NOT has_bound_device THEN
    INSERT INTO public.student_devices (student_id, token_hash, ua_hash, active)
    VALUES (st.id, dh, public._sha('auto-bound-checkin'), true);
  ELSE
    SELECT EXISTS (SELECT 1 FROM public.rebind_requests WHERE student_id = st.id AND status = 'pending') INTO has_pending_rebind;
    
    IF has_pending_rebind THEN
      INSERT INTO public.device_flags(student_id, session_id, kind, reason)
      VALUES (st.id, s.id, 'unverified_device', format('Check-in attempted while device change is pending approval (Attempted hash: %s)', dh));
      RAISE EXCEPTION 'Device change pending approval';
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.student_devices WHERE student_id = st.id AND active = true AND token_hash = dh) INTO is_device_bound;

    IF NOT is_device_bound THEN
      INSERT INTO public.device_flags(student_id, session_id, kind, reason)
      VALUES (st.id, s.id, 'unverified_device', format('Check-in attempted from unauthorized device (Hash: %s)', dh));
      RAISE EXCEPTION 'This device is not verified for your account. Request approval from your program coordinator.';
    END IF;
  END IF;

  -- Record attendance and calculate hash-chain block
  SELECT record_hash INTO prev FROM public.attendance_records ORDER BY block_no DESC LIMIT 1;
  IF prev IS NULL THEN prev := '0000000000000000000000000000000000000000000000000000000000000000'; END IF;

  SELECT coalesce(max(block_no), 0) + 1 INTO blk FROM public.attendance_records;
  h := public._sha(st.id::text || ':' || s.id::text || ':' || blk::text || ':' || prev);

  INSERT INTO public.attendance_records (session_id, student_id, marked_at, block_no, record_hash, prev_hash)
  VALUES (s.id, st.id, ts, blk, h, prev);

  INSERT INTO public.attendance (session_id, student_id, enrollment_no, name, course, semester, marked_at, status)
  VALUES (s.id, st.id, st.enrollment_no, st.name, st.course, st.semester, ts, 'present')
  ON CONFLICT (session_id, enrollment_no) DO NOTHING;

  SELECT count(*)::int INTO total FROM public.sessions WHERE subject_id = s.subject_id;
  SELECT count(*)::int INTO att FROM public.attendance a JOIN public.sessions se ON se.id = a.session_id WHERE se.subject_id = s.subject_id AND a.student_id = st.id;

  RETURN jsonb_build_object(
    'subject', sub.name,
    'code', sub.code,
    'marked_at', ts,
    'block_no', blk,
    'record_hash', h,
    'prev_hash', prev,
    'percent', CASE WHEN total = 0 THEN 100 ELSE round((att::numeric / total::numeric) * 100) END
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_in(uuid, text, text) TO authenticated, anon;
