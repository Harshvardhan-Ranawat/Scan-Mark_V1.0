import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { createHash } from "crypto";
import { studentEmail } from "./student";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

export const activateStudent = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({
      enrollment: z.string().trim().min(1).max(40),
      code: z.string().trim().min(4).max(20),
      password: z.string().min(8).max(72),
      deviceToken: z.string().min(16).max(128),
      ua: z.string().max(500),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const enr = data.enrollment.toUpperCase();
    const { data: st } = await supabaseAdmin.from("students").select("id, user_id").eq("enrollment_no", enr).maybeSingle();
    if (!st) return { ok: false as const, error: "Enrollment number not found. Ask your coordinator." };
    if (st.user_id) return { ok: false as const, error: "This account is already activated. Please sign in." };
    const { data: act } = await supabaseAdmin.from("student_activation").select("code").eq("student_id", st.id).maybeSingle();
    if (!act || act.code !== data.code.toUpperCase()) return { ok: false as const, error: "Activation code is incorrect." };

    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email: studentEmail(enr), password: data.password, email_confirm: true,
    });
    if (error || !created.user) return { ok: false as const, error: "Could not create account. Try again." };
    const uid = created.user.id;
    await supabaseAdmin.from("user_roles").insert({ user_id: uid, role: "student" });
    await supabaseAdmin.from("students").update({ user_id: uid, activated_at: new Date().toISOString() }).eq("id", st.id);
    await supabaseAdmin.from("student_devices").insert({ student_id: st.id, token_hash: sha(data.deviceToken), ua_hash: sha(data.ua) });
    await supabaseAdmin.from("student_activation").delete().eq("student_id", st.id);
    return { ok: true as const };
  });
