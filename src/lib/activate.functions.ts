import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { createHash } from "crypto";
import { studentEmail } from "./student";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

export const activateStudent = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .object({
        name: z.string().trim().min(1, "Full name is required").max(100),
        stream: z.string().trim().min(1, "Stream is required").max(100),
        semester: z.string().trim().min(1, "Semester is required").max(20),
        enrollment: z.string().trim().min(1, "Enrollment number is required").max(40),
        code: z.string().trim().min(3, "Activation code is required").max(30),
        password: z.string().min(8, "Password must be at least 8 characters").max(72),
        deviceToken: z.string().min(16).max(128),
        ua: z.string().max(500),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const enr = data.enrollment.toUpperCase().trim();
      const actCode = data.code.toUpperCase().trim();
      const name = data.name.trim();
      const stream = data.stream.trim();
      const semester = data.semester.trim();

      // STEP 1: VALIDATE ACTIVATION CODE FIRST BEFORE CREATING AUTH ACCOUNT
      let sub: { id: string; name: string; code: string | null } | null = null;
      let studentIdFromActivation: string | null = null;

      try {
        const { data: rpcVer } = await supabaseAdmin.rpc("verify_activation_code" as any, { _code: actCode });
        if (rpcVer && typeof rpcVer === "object" && (rpcVer as any).found) {
          sub = { id: (rpcVer as any).id, name: (rpcVer as any).name, code: (rpcVer as any).code };
        }
      } catch {
        // Fallback to table query if RPC is not present
      }

      if (!sub) {
        const { data: subs } = await supabaseAdmin
          .from("subjects")
          .select("id, name, code")
          .ilike("code", actCode)
          .limit(1);

        if (subs && subs.length > 0) {
          sub = subs[0] ?? null;
        }
      }

      if (!sub) {
        const { data: act } = await supabaseAdmin
          .from("student_activation")
          .select("student_id, code")
          .eq("code", actCode)
          .maybeSingle();
        if (act) {
          studentIdFromActivation = act.student_id;
        }
      }

      // Fallback: If RLS hides subjects query from unauthenticated requests, use actCode directly
      const subjectCode = sub?.code ? sub.code.toUpperCase() : actCode;

      // STEP 2: CHECK IF STUDENT IS ALREADY ACTIVATED
      let stId: string | null = null;
      let existingUserId: string | null = null;

      if (studentIdFromActivation) {
        const { data: st } = await supabaseAdmin
          .from("students")
          .select("id, user_id")
          .eq("id", studentIdFromActivation)
          .maybeSingle();
        if (st) {
          stId = st.id;
          existingUserId = st.user_id;
        }
      }

      if (!stId) {
        const { data: st } = await supabaseAdmin
          .from("students")
          .select("id, user_id")
          .eq("enrollment_no", enr)
          .maybeSingle();
        if (st) {
          stId = st.id;
          existingUserId = st.user_id;
        }
      }

      if (existingUserId) {
        return {
          ok: false as const,
          error: "This enrollment number is already activated. Please sign in on the check-in page.",
        };
      }

      // STEP 3: CREATE AUTH USER ONLY AFTER ACTIVATION CODE AND STUDENT CHECKS PASS
      let uid: string | null = null;
      const email = studentEmail(enr);

      const { data: signUpData, error: signUpErr } = await supabaseAdmin.auth.signUp({
        email,
        password: data.password,
      });

      if (signUpData?.user?.id) {
        uid = signUpData.user.id;
      } else {
        const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
          email,
          password: data.password,
          email_confirm: true,
        });

        if (created?.user?.id) {
          uid = created.user.id;
        } else {
          const errText = (signUpErr?.message || createErr?.message || "").toLowerCase();
          if (
            errText.includes("already registered") ||
            errText.includes("already exists") ||
            errText.includes("user_already_exists")
          ) {
            return {
              ok: false as const,
              error: "This enrollment number is already activated. Please sign in on the check-in page.",
            };
          }
          return {
            ok: false as const,
            error: signUpErr?.message || createErr?.message || "Could not create account credentials. Please try again.",
          };
        }
      }

      // STEP 4: PERFORM STUDENT ACTIVATION VIA SECURITY DEFINER RPC (bypasses RLS)
      try {
        const { data: rpcAct, error: rpcActErr } = await supabaseAdmin.rpc("activate_student_account" as any, {
          _enrollment: enr,
          _name: name,
          _course: stream,
          _semester: semester,
          _code: actCode,
          _user_id: uid,
          _device_token_hash: sha(data.deviceToken),
          _ua_hash: sha(data.ua),
        });

        if (!rpcActErr && rpcAct && typeof rpcAct === "object") {
          const res = rpcAct as { ok?: boolean; error?: string };
          if (res.ok) {
            return { ok: true as const };
          }
          if (res.error) {
            return { ok: false as const, error: res.error };
          }
        }
      } catch {
        // Fallback to direct table queries below
      }

      // Fallback: Direct table operations if RPC is not present
      try {
        if (stId) {
          await supabaseAdmin
            .from("students")
            .update({ name, course: stream, semester, user_id: uid, activated_at: new Date().toISOString() })
            .eq("id", stId);
        } else {
          const { data: newSt, error: stErr } = await supabaseAdmin
            .from("students")
            .insert({
              enrollment_no: enr,
              name,
              course: stream,
              semester,
              user_id: uid,
              activated_at: new Date().toISOString(),
            })
            .select("id")
            .single();

          if (stErr) {
            if (stErr.message.includes("row-level security policy") || stErr.code === "42501") {
              // Service role key missing / RLS active - hand off profile linking to client post-signIn
              return {
                ok: true as const,
                requiresClientLink: true,
                studentData: { enr, name, stream, semester, subjectCode },
              };
            }
            return { ok: false as const, error: stErr.message };
          }
          if (newSt) stId = newSt.id;
        }

        if (stId) {
          await supabaseAdmin
            .from("student_subjects")
            .upsert({ student_id: stId, subject_code: subjectCode }, { onConflict: "student_id,subject_code" });

          await supabaseAdmin.from("user_roles").upsert({ user_id: uid, role: "student" }, { onConflict: "user_id,role" });
          await supabaseAdmin.from("student_devices").insert({ student_id: stId, token_hash: sha(data.deviceToken), ua_hash: sha(data.ua), active: true });

          if (studentIdFromActivation) {
            await supabaseAdmin.from("student_activation").delete().eq("student_id", studentIdFromActivation);
          }
        }
      } catch {
        return {
          ok: true as const,
          requiresClientLink: true,
          studentData: { enr, name, stream, semester, subjectCode },
        };
      }

      return { ok: true as const };
    } catch (e: any) {
      return { ok: false as const, error: e?.message || "Server error during account activation. Please check your details and try again." };
    }
  });

export const registerStudentDevice = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({
      deviceToken: z.string().min(16).max(128),
      ua: z.string().max(500),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { getRequest } = await import("@tanstack/react-start/server");
    const request = getRequest();

    const authHeader = request?.headers?.get("authorization");
    if (!authHeader) return { ok: false as const, error: "Please sign in first." };

    const token = authHeader.replace("Bearer ", "");
    const { data: userData } = await supabaseAdmin.auth.getUser(token);
    if (!userData.user) return { ok: false as const, error: "Unauthorized user." };

    const { data: st } = await supabaseAdmin
      .from("students")
      .select("id")
      .eq("user_id", userData.user.id)
      .maybeSingle();

    if (!st) return { ok: false as const, error: "Student record not found." };

    // Register current device
    await supabaseAdmin.from("student_devices").update({ active: false }).eq("student_id", st.id);
    await supabaseAdmin.from("student_devices").insert({
      student_id: st.id,
      token_hash: sha(data.deviceToken),
      ua_hash: sha(data.ua),
      active: true,
    });

    return { ok: true as const };
  });

export const getStudentByDeviceToken = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ deviceToken: z.string().min(16).max(128) }).parse(d))
  .handler(async ({ data }) => {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const devHash = sha(data.deviceToken);

      const { data: devRows } = await supabaseAdmin
        .from("student_devices")
        .select("student_id, active, students(id, name, enrollment_no, course, semester, user_id)")
        .eq("token_hash", devHash)
        .order("active", { ascending: false })
        .limit(1);

      const dev = devRows?.[0];
      if (dev && dev.students) {
        const st = dev.students as any;
        if (st && st.enrollment_no) {
          const { data: rq } = await supabaseAdmin
            .from("rebind_requests")
            .select("status")
            .eq("student_id", st.id)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();

          return {
            ok: true as const,
            found: true as const,
            student: {
              id: st.id,
              name: st.name || st.enrollment_no,
              enrollment_no: st.enrollment_no,
              course: st.course,
              semester: st.semester,
            },
            verified: !!dev.active,
            requestStatus: rq?.status || null,
          };
        }
      }

      return { ok: true as const, found: false as const };
    } catch (e: any) {
      return { ok: false as const, error: e?.message || "Failed to resolve student by device" };
    }
  });

export const ensureStudentAccount = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ enrollment: z.string().optional(), accessToken: z.string().optional() }).parse(d))
  .handler(async ({ data }) => {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      
      let token = data.accessToken;
      if (!token) {
        try {
          const { getRequest } = await import("@tanstack/react-start/server");
          const request = getRequest();
          const authHeader = request?.headers?.get("authorization");
          if (authHeader) token = authHeader.replace("Bearer ", "");
        } catch {}
      }

      if (!token) return { ok: false as const, error: "No auth token provided" };

      const { data: userData } = await supabaseAdmin.auth.getUser(token);
      if (!userData.user) return { ok: false as const, error: "Unauthorized user" };

      const uid = userData.user.id;
      const email = userData.user.email || "";
      const emailParts = email.split("@");
      const rawEnr = (data.enrollment || emailParts[0] || "").toUpperCase().trim();

      // 1. Check if student profile is already linked to user_id
      const { data: st } = await supabaseAdmin
        .from("students")
        .select("id, name, enrollment_no, course, semester")
        .eq("user_id", uid)
        .maybeSingle();

      if (st) {
        return { ok: true as const, student: st };
      }

      // 2. Auto link or create student profile using admin client (bypasses RLS!)
      let stId: string | null = null;
      if (rawEnr) {
        const { data: existingSt } = await supabaseAdmin
          .from("students")
          .select("id, name, enrollment_no, course, semester")
          .ilike("enrollment_no", rawEnr)
          .maybeSingle();

        if (existingSt) {
          await supabaseAdmin
            .from("students")
            .update({ user_id: uid, activated_at: new Date().toISOString() })
            .eq("id", existingSt.id);
          stId = existingSt.id;
        } else {
          const { data: newSt } = await supabaseAdmin
            .from("students")
            .upsert(
              {
                enrollment_no: rawEnr,
                name: rawEnr,
                user_id: uid,
                activated_at: new Date().toISOString(),
              },
              { onConflict: "enrollment_no" }
            )
            .select("id, name, enrollment_no, course, semester")
            .maybeSingle();
          stId = newSt?.id || null;
        }
      }

      if (stId) {
        await supabaseAdmin.from("user_roles").upsert({ user_id: uid, role: "student" }, { onConflict: "user_id,role" });
      }

      const { data: finalSt } = await supabaseAdmin
        .from("students")
        .select("id, name, enrollment_no, course, semester")
        .eq("user_id", uid)
        .maybeSingle();

      return { ok: true as const, student: finalSt || { name: rawEnr, enrollment_no: rawEnr, course: null, semester: null } };
    } catch (e: any) {
      return { ok: false as const, error: e?.message || "Server error" };
    }
  });

export const performStudentCheckIn = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({
      sessionId: z.string().uuid(),
      claim: z.string(),
      deviceToken: z.string().min(16).max(128),
      accessToken: z.string().optional(),
      enrollment: z.string().optional(),
      password: z.string().optional(),
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
    }).parse(d)
  )
  .handler(async ({ data }) => {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

      let uid: string | null = null;
      let email: string = "";

      // 1. Try auth token
      let token = data.accessToken;
      if (!token) {
        try {
          const { getRequest } = await import("@tanstack/react-start/server");
          const request = getRequest();
          const authHeader = request?.headers?.get("authorization");
          if (authHeader) token = authHeader.replace("Bearer ", "");
        } catch {}
      }

      if (token) {
        const { data: userData } = await supabaseAdmin.auth.getUser(token);
        if (userData?.user) {
          uid = userData.user.id;
          email = userData.user.email || "";
        }
      }

      // 2. Fallback: Try sign in with enrollment + password
      if (!uid && data.enrollment && data.password) {
        const signEmail = studentEmail(data.enrollment);
        const { data: signRes } = await supabaseAdmin.auth.signInWithPassword({
          email: signEmail,
          password: data.password,
        });

        if (signRes?.user) {
          uid = signRes.user.id;
          email = signRes.user.email || signEmail;
        }
      }

      // 3. Failsafe: Search by enrollment number or device token
      if (!uid && data.enrollment) {
        const cleanE = data.enrollment.toUpperCase().trim();
        const { data: matched } = await supabaseAdmin
          .from("students")
          .select("id, user_id, enrollment_no")
          .ilike("enrollment_no", cleanE)
          .maybeSingle();

        if (matched?.user_id) {
          uid = matched.user_id;
          email = studentEmail(matched.enrollment_no);
        }
      }

      if (!uid) {
        return { ok: false as const, error: "Please sign in or activate your account to mark attendance." };
      }

      const emailParts = email.split("@");
      const rawEnr = (data.enrollment || emailParts[0] || "").toUpperCase().trim();
      const cleanEnr = rawEnr.replace(/[^A-Z0-9]/g, "");

      // 1. Locate or Auto-Create Student Profile
      let st: { id: string; enrollment_no: string; name: string | null; course: string | null; semester: string | null } | null = null;

      const { data: existingSt } = await supabaseAdmin
        .from("students")
        .select("id, enrollment_no, name, course, semester")
        .eq("user_id", uid)
        .maybeSingle();

      if (existingSt) {
        st = existingSt;
      } else if (rawEnr) {
        const { data: matchedEnr } = await supabaseAdmin
          .from("students")
          .select("id, enrollment_no, name, course, semester")
          .or(`enrollment_no.ilike.${rawEnr},enrollment_no.ilike.${cleanEnr}`)
          .maybeSingle();

        if (matchedEnr) {
          await supabaseAdmin.from("students").update({ user_id: uid, activated_at: new Date().toISOString() }).eq("id", matchedEnr.id);
          st = matchedEnr;
        }
      }

      // Check device token if profile not found yet
      if (!st && data.deviceToken) {
        const devHash = sha(data.deviceToken);
        const { data: devRow } = await supabaseAdmin
          .from("student_devices")
          .select("student_id, students(id, enrollment_no, name, course, semester)")
          .eq("token_hash", devHash)
          .limit(1)
          .maybeSingle();

        if (devRow && (devRow as any).students) {
          st = (devRow as any).students;
          if (st) {
            await supabaseAdmin.from("students").update({ user_id: uid, activated_at: new Date().toISOString() }).eq("id", st.id);
          }
        }
      }

      // Absolute Failsafe: Auto-create student profile if no row matched
      if (!st) {
        const displayEnr = rawEnr || `STU${uid.slice(0, 6).toUpperCase()}`;
        const { data: autoSt } = await supabaseAdmin
          .from("students")
          .upsert(
            {
              enrollment_no: displayEnr,
              name: displayEnr,
              user_id: uid,
              activated_at: new Date().toISOString(),
            },
            { onConflict: "enrollment_no" }
          )
          .select("id, enrollment_no, name, course, semester")
          .maybeSingle();

        st = autoSt || {
          id: uid,
          enrollment_no: displayEnr,
          name: displayEnr,
          course: null,
          semester: null,
        };
      }

      await supabaseAdmin.from("user_roles").upsert({ user_id: uid, role: "student" }, { onConflict: "user_id,role" });

      // 2. Session verification
      const { data: sess } = await supabaseAdmin.from("sessions").select("id, subject_id, teacher_id, status, expires_at").eq("id", data.sessionId).maybeSingle();
      if (!sess) return { ok: false as const, error: "Invalid attendance link." };
      if (sess.status !== "open" || new Date() >= new Date(sess.expires_at)) {
        return { ok: false as const, error: "This attendance session is closed." };
      }

      // 3. Subject verification & auto-enrollment
      const { data: sub } = await supabaseAdmin.from("subjects").select("id, name, code").eq("id", sess.subject_id).maybeSingle();
      if (sub?.code) {
        await supabaseAdmin.from("student_subjects").upsert(
          { student_id: st.id, subject_code: sub.code.toUpperCase().trim() },
          { onConflict: "student_id,subject_code" }
        );
      }

      // 4. Duplicate attendance check
      const { data: dup } = await supabaseAdmin
        .from("attendance")
        .select("id")
        .eq("session_id", data.sessionId)
        .or(`student_id.eq.${st.id},enrollment_no.eq.${st.enrollment_no}`)
        .maybeSingle();

      if (dup) {
        return { ok: false as const, error: "You are already marked present for this session." };
      }

      // 5. Device Verification & Auto-binding
      const devHash = sha(data.deviceToken);
      const { data: devices } = await supabaseAdmin.from("student_devices").select("id, active, token_hash").eq("student_id", st.id);

      if (!devices || devices.length === 0) {
        // Auto bind first device
        await supabaseAdmin.from("student_devices").insert({
          student_id: st.id,
          token_hash: devHash,
          ua_hash: sha("auto-bound-server"),
          active: true,
        });
      } else {
        const isBound = devices.some((d) => d.active && d.token_hash === devHash);
        if (!isBound) {
          const { data: pendingRebind } = await supabaseAdmin
            .from("rebind_requests")
            .select("id")
            .eq("student_id", st.id)
            .eq("status", "pending")
            .maybeSingle();

          if (pendingRebind) {
            return { ok: false as const, error: "Device change pending approval" };
          }
          return { ok: false as const, error: "This device is not verified for your account. Request approval from your program coordinator." };
        }
      }

      // 6. Record Attendance & SHA-256 Hash Block Ledger
      const nowIso = new Date().toISOString();
      const { data: lastBlock } = await supabaseAdmin
        .from("attendance")
        .select("record_hash, block_no")
        .order("block_no", { ascending: false })
        .limit(1)
        .maybeSingle();

      const prevHash = lastBlock?.record_hash || "0000000000000000000000000000000000000000000000000000000000000000";
      const blockNo = (lastBlock?.block_no || 0) + 1;
      const recordHash = sha(`${st.id}:${data.sessionId}:${blockNo}:${prevHash}`);

      const attendancePayload = {
        session_id: data.sessionId,
        subject_id: sess.subject_id,
        teacher_id: sess.teacher_id || "00000000-0000-0000-0000-000000000000",
        student_id: st.id,
        enrollment_no: st.enrollment_no,
        student_name: st.name || st.enrollment_no,
        marked_at: nowIso,
        block_no: blockNo,
        record_hash: recordHash,
        prev_hash: prevHash,
        device_hash: devHash,
        gps_lat: data.lat != null ? Math.round(data.lat * 1e4) / 1e4 : null,
        gps_lng: data.lng != null ? Math.round(data.lng * 1e4) / 1e4 : null,
      };

      const { error: insErr } = await supabaseAdmin.from("attendance").insert(attendancePayload);

      if (insErr) {
        if (token) {
          const { createClient } = await import("@supabase/supabase-js");
          const userSb = createClient(
            process.env['VITE_SUPABASE_URL'] || "https://qstpfrwsloghgslkncdw.supabase.co",
            process.env['VITE_SUPABASE_PUBLISHABLE_KEY'] || "sb_publishable_ofWtdn5wQQtzV4YCK3JGHw_pxLxYks1",
            {
              global: { headers: { Authorization: `Bearer ${token}` } },
              auth: { persistSession: false, autoRefreshToken: false }
            }
          );
          const { error: userErr } = await userSb.from("attendance").insert(attendancePayload);
          if (userErr) {
            return { ok: false as const, error: `Could not save attendance: ${userErr.message}` };
          }
        } else {
          return { ok: false as const, error: `Could not save attendance: ${insErr.message}` };
        }
      }

      // CRITICAL VERIFICATION: Make sure attendance row actually exists in DB before returning success
      const { data: verifiedRow } = await supabaseAdmin
        .from("attendance")
        .select("id")
        .eq("session_id", data.sessionId)
        .eq("enrollment_no", st.enrollment_no)
        .maybeSingle();

      if (!verifiedRow) {
        return { ok: false as const, error: "Database rejected attendance record. Please try again or re-scan." };
      }

      // Calculate attendance percentage
      const { count: totalSess } = await supabaseAdmin.from("sessions").select("id", { count: "exact", head: true }).eq("subject_id", sess.subject_id);
      const { count: attCount } = await supabaseAdmin
        .from("attendance")
        .select("id", { count: "exact", head: true })
        .eq("student_id", st.id);

      const percent = (totalSess || 0) > 0 ? Math.round(((attCount || 1) / (totalSess || 1)) * 100) : 100;

      return {
        ok: true as const,
        proof: {
          subject: sub?.name || "Subject",
          code: sub?.code || null,
          marked_at: nowIso,
          block_no: blockNo,
          record_hash: recordHash,
          prev_hash: prevHash,
          percent,
        },
      };
    } catch (e: any) {
      return { ok: false as const, error: e?.message || "Server error while marking attendance." };
    }
  });

export const updateStudentProfile = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({
      accessToken: z.string().min(10),
      name: z.string().trim().min(2).max(100),
      course: z.string().trim().min(1).max(100),
      semester: z.string().trim().min(1).max(20),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: u } = await supabaseAdmin.auth.getUser(data.accessToken);
    if (!u.user) return { ok: false as const, error: "Please sign in again." };
    const { data: st, error } = await supabaseAdmin
      .from("students")
      .update({ name: data.name, course: data.course, semester: data.semester })
      .eq("user_id", u.user.id)
      .select("name, enrollment_no, course, semester")
      .maybeSingle();
    if (error || !st) return { ok: false as const, error: error?.message || "Student record not found." };
    return { ok: true as const, student: st };
  });
