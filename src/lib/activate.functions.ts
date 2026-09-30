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
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const enr = data.enrollment.toUpperCase();
    const actCode = data.code.toUpperCase();
    const name = data.name.trim();
    const stream = data.stream.trim();
    const semester = data.semester.trim();

    // 1. Find subject matching activation code or subject code
    const { data: sub } = await supabaseAdmin
      .from("subjects")
      .select("id, name, code, activation_code")
      .or(`activation_code.ilike.${actCode},code.ilike.${actCode}`)
      .maybeSingle();

    // 2. Also check student_activation table for pre-assigned individual codes
    let studentIdFromActivation: string | null = null;
    if (!sub) {
      const { data: act } = await supabaseAdmin
        .from("student_activation")
        .select("student_id, code")
        .eq("code", actCode)
        .maybeSingle();
      if (act) {
        studentIdFromActivation = act.student_id;
      } else {
        return {
          ok: false as const,
          error: "Invalid activation code. Please enter the valid activation code given by your teacher.",
        };
      }
    }

    // 3. Find existing student if any
    let stId: string | null = null;
    let userId: string | null = null;

    if (studentIdFromActivation) {
      const { data: st } = await supabaseAdmin
        .from("students")
        .select("id, user_id")
        .eq("id", studentIdFromActivation)
        .maybeSingle();
      if (st) {
        stId = st.id;
        userId = st.user_id;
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
        userId = st.user_id;
      }
    }

    if (userId) {
      return {
        ok: false as const,
        error: "This enrollment number is already activated. Please sign in on the check-in page.",
      };
    }

    // Upsert/Create student record
    if (stId) {
      await supabaseAdmin
        .from("students")
        .update({
          name,
          course: stream,
          semester,
        })
        .eq("id", stId);
    } else {
      const { data: newSt, error: stErr } = await supabaseAdmin
        .from("students")
        .insert({
          enrollment_no: enr,
          name,
          course: stream,
          semester,
        })
        .select("id")
        .single();

      if (stErr || !newSt) {
        return { ok: false as const, error: "Could not create student record. Please try again." };
      }
      stId = newSt.id;
    }

    // Auto enroll in the subject
    const subjectCode = sub?.code ? sub.code.toUpperCase() : actCode;
    await supabaseAdmin
      .from("student_subjects")
      .upsert({ student_id: stId, subject_code: subjectCode }, { onConflict: "student_id,subject_code" });

    // Create auth account
    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email: studentEmail(enr),
      password: data.password,
      email_confirm: true,
    });

    if (error || !created.user) {
      return { ok: false as const, error: error?.message || "Could not create account credentials." };
    }

    const uid = created.user.id;
    await supabaseAdmin.from("user_roles").upsert({ user_id: uid, role: "student" }, { onConflict: "user_id,role" });
    await supabaseAdmin.from("students").update({ user_id: uid, activated_at: new Date().toISOString() }).eq("id", stId);
    await supabaseAdmin.from("student_devices").insert({ student_id: stId, token_hash: sha(data.deviceToken), ua_hash: sha(data.ua), active: true });

    if (studentIdFromActivation) {
      await supabaseAdmin.from("student_activation").delete().eq("student_id", studentIdFromActivation);
    }

    return { ok: true as const };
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
