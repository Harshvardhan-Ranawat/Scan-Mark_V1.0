import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  codeSchema,
  coordinateSchema,
  deviceTokenSchema,
  enrollmentSchema,
  passwordSchema,
  uuidSchema,
} from "./validation";

// Server-only modules are imported dynamically inside handlers so they never reach the
// browser bundle.
const server = () => import("./server/context.server");

type Fail = { ok: false; code: string; message: string };
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });
const RATE_LIMITED = fail("rate_limited", "Too many attempts. Wait a minute and try again.");

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------
export const activateStudent = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z
      .object({
        name: z.string().trim().min(2, "Enter your full name").max(100),
        course: z.string().trim().min(1, "Enter your course/stream").max(80),
        semester: z.string().trim().min(1, "Enter your semester").max(20),
        enrollment: enrollmentSchema,
        code: codeSchema,
        password: passwordSchema,
        deviceToken: deviceTokenSchema,
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, clientIp, rateLimit, userAgentHash } = await server();
    const { runActivation } = await import("./server/activation-workflow");
    const { sha256Hex } = await import("./crypto");
    const ip = clientIp();
    if (
      !(await rateLimit(`activate:ip:${ip}`, 20, 600)) ||
      !(await rateLimit(`activate:enr:${data.enrollment}`, 8, 600))
    ) {
      return RATE_LIMITED;
    }
    const outcome = await runActivation(
      {
        precheck: async (enrollment, code) => {
          const { data: r, error } = await supabaseAdmin.rpc("activation_precheck", {
            _enrollment: enrollment,
            _code: code,
          });
          if (error) throw new Error(error.message);
          return r as never;
        },
        createUser: async (email, password) => {
          // email_confirm: the address is an internal login handle under the reserved .invalid
          // TLD; it can never receive mail, so there is nothing to confirm.
          const { data: u, error } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            app_metadata: { account_type: "student" },
          });
          if (error || !u.user) return { error: error?.message ?? "unknown" };
          return { id: u.user.id };
        },
        finalize: async (a) => {
          const { data: r, error } = await supabaseAdmin.rpc("activation_finalize", {
            _user_id: a.userId,
            _enrollment: a.enrollment,
            _code: a.code,
            _name: a.name,
            _course: a.course,
            _semester: a.semester,
            _device_hash: a.deviceHash,
            _ua_hash: a.uaHash,
          });
          if (error) throw new Error(error.message);
          return r as never;
        },
        isOrphan: async (userId) => {
          const { data: r, error } = await supabaseAdmin.rpc("activation_orphan", {
            _user_id: userId,
          });
          if (error) throw new Error(error.message);
          return r === true;
        },
        deleteUser: async (userId) => {
          const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
          if (error) throw new Error(error.message);
        },
        newLoginEmail: () => `stu-${crypto.randomUUID()}@students.scanmark.invalid`,
        log: (m, d) => console.error(`[activation] ${m}`, d),
      },
      {
        enrollment: data.enrollment,
        code: data.code,
        name: data.name,
        course: data.course,
        semester: data.semester,
        password: data.password,
        deviceHash: await sha256Hex(data.deviceToken),
        uaHash: await userAgentHash(),
      },
    );
    if (!outcome.ok) return fail(outcome.code, outcome.message);
    return { ok: true as const };
  });

// ---------------------------------------------------------------------------
// Student sign-in (enrollment + password). Returns the user's own session tokens; the
// browser stores them with supabase.auth.setSession.
// ---------------------------------------------------------------------------
export const studentSignIn = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ enrollment: enrollmentSchema, password: z.string().min(1).max(72) }).parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, clientIp, rateLimit, publicClient } = await server();
    if (
      !(await rateLimit(`signin:ip:${clientIp()}`, 30, 600)) ||
      !(await rateLimit(`signin:enr:${data.enrollment}`, 10, 600))
    ) {
      return RATE_LIMITED;
    }
    const generic = fail(
      "invalid_credentials",
      "Enrollment number or password is incorrect, or the account is not activated yet.",
    );
    const { data: uid } = await supabaseAdmin.rpc("student_login_user", {
      _enrollment: data.enrollment,
    });
    if (!uid) return generic;
    const { data: u } = await supabaseAdmin.auth.admin.getUserById(uid);
    const email = u.user?.email;
    if (!email) return generic;
    const { data: s, error } = await publicClient().auth.signInWithPassword({
      email,
      password: data.password,
    });
    if (error || !s.session) return generic;
    return {
      ok: true as const,
      access_token: s.session.access_token,
      refresh_token: s.session.refresh_token,
    };
  });

/** An approved browser can pre-fill the enrollment field; it never signs anyone in. */
export const deviceHint = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ deviceToken: deviceTokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin, clientIp, rateLimit } = await server();
    const { sha256Hex } = await import("./crypto");
    if (!(await rateLimit(`hint:ip:${clientIp()}`, 30, 60))) return { enrollment: null };
    const { data: enr } = await supabaseAdmin.rpc("device_hint", {
      _device_hash: await sha256Hex(data.deviceToken),
    });
    return { enrollment: (enr as string | null) ?? null };
  });

export const resetStudentPassword = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ enrollment: enrollmentSchema, code: codeSchema, password: passwordSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, clientIp, rateLimit } = await server();
    if (
      !(await rateLimit(`reset:ip:${clientIp()}`, 10, 600)) ||
      !(await rateLimit(`reset:enr:${data.enrollment}`, 5, 600))
    ) {
      return RATE_LIMITED;
    }
    const { data: r, error } = await supabaseAdmin.rpc("consume_student_reset_code", {
      _enrollment: data.enrollment,
      _code: data.code,
    });
    if (error) return fail("server_error", "Could not check the reset code. Please try again.");
    const res = r as { ok: boolean; user_id?: string; code?: string; message?: string };
    if (!res.ok || !res.user_id)
      return fail(res.code ?? "invalid_code", res.message ?? "The reset code is not valid.");
    const { error: upd } = await supabaseAdmin.auth.admin.updateUserById(res.user_id, {
      password: data.password,
    });
    if (upd) {
      return fail(
        "update_failed",
        "The code was accepted but the password could not be changed. Ask your faculty for a new code.",
      );
    }
    return { ok: true as const };
  });

// ---------------------------------------------------------------------------
// Scan: exchange the short-lived QR token for a ~2 minute claim (per-IP rate limited).
// ---------------------------------------------------------------------------
export const exchangeClaim = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ sessionId: uuidSchema, token: z.string().max(64) }).parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, clientIp, rateLimit } = await server();
    if (!(await rateLimit(`claim:ip:${clientIp()}`, 60, 60))) return RATE_LIMITED;
    const { data: r, error } = await supabaseAdmin.rpc("claim_checkin", {
      _session_id: data.sessionId,
      _token: data.token,
    });
    if (error) return fail("server_error", "Could not validate the QR code. Please scan again.");
    return r as { ok: true; claim: string; claim_expires_at: string; server_time: string } | Fail;
  });

// ---------------------------------------------------------------------------
// Check-in. Identity comes only from the verified bearer token.
// ---------------------------------------------------------------------------
export type CheckInReceipt = {
  ok: true;
  duplicate: boolean;
  attendance_id: string;
  session_id: string;
  subject_name: string;
  subject_code: string;
  student_name: string;
  enrollment_no: string;
  marked_at: string;
  block_no: number;
  record_hash: string;
  prev_hash: string;
  ledger_index: number;
  block_hash: string;
  location_captured: boolean;
  stats: {
    completed_sessions: number;
    attended_sessions: number;
    percent: number | null;
    live_sessions: number;
    live_present: number;
  };
};

export const performStudentCheckIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        sessionId: uuidSchema,
        claim: z.string().max(64),
        deviceToken: deviceTokenSchema,
        location: coordinateSchema,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, rateLimit } = await server();
    const { sha256Hex } = await import("./crypto");
    const { data: cfg } = await supabaseAdmin
      .from("app_settings")
      .select("checkin_rate_limit_per_minute")
      .single();
    if (
      !(await rateLimit(
        `checkin:user:${context.userId}`,
        cfg?.checkin_rate_limit_per_minute ?? 10,
        60,
      ))
    )
      return RATE_LIMITED;
    const args: {
      _user_id: string;
      _session_id: string;
      _claim: string;
      _device_hash: string;
      _lat?: number;
      _lng?: number;
      _accuracy_m?: number;
    } = {
      _user_id: context.userId,
      _session_id: data.sessionId,
      _claim: data.claim,
      _device_hash: await sha256Hex(data.deviceToken),
    };
    if (data.location) {
      args._lat = data.location.lat;
      args._lng = data.location.lng;
      if (data.location.accuracy !== null) args._accuracy_m = data.location.accuracy;
    }
    const { data: r, error } = await supabaseAdmin.rpc("check_in", args);
    // Fail closed: any database error means nothing was saved.
    if (error)
      return fail(
        "not_saved",
        "Attendance was NOT saved because of a server error. Please press Mark Present again.",
      );
    return r as unknown as CheckInReceipt | Fail;
  });

export const requestDeviceChange = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({ deviceToken: deviceTokenSchema, reason: z.string().trim().min(3).max(500) })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, rateLimit, userAgentHash } = await server();
    const { sha256Hex } = await import("./crypto");
    if (!(await rateLimit(`rebind:user:${context.userId}`, 5, 3600))) return RATE_LIMITED;
    const { data: r, error } = await supabaseAdmin.rpc("request_rebind", {
      _user_id: context.userId,
      _new_token_hash: await sha256Hex(data.deviceToken),
      _new_ua_hash: await userAgentHash(),
      _reason: data.reason,
    });
    if (error) return fail("server_error", "Could not submit the request. Please try again.");
    return r as { ok: true; request_id: string; status: string } | Fail;
  });

/** Fill missing course/semester once (other profile fields are managed by faculty). */
export const completeStudentProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        course: z.string().trim().min(1).max(80),
        semester: z.string().trim().min(1).max(20),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("update_my_profile", {
      _course: data.course,
      _semester: data.semester,
    });
    if (error) return fail("server_error", error.message);
    return { ok: true as const };
  });
