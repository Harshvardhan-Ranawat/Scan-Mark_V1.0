import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { uuidSchema } from "./validation";

/**
 * Staff actions run as the signed-in user (their verified bearer token), so every role and
 * ownership check happens inside the database functions; nothing here uses the service key.
 */

type Fail = { ok: false; message: string };
const asFail = (error: { message: string }): Fail => ({ ok: false, message: error.message });

// Each function spells out createServerFn(...) in full: the TanStack compiler only recognises
// server functions written as a direct createServerFn() chain. Wrapping it in a helper ships
// the handler to the browser instead.
export const onboardStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        role: z.enum(["faculty", "coordinator", "dean"]),
        programme: z.enum(["DFIS", "CS", "AIDS"]).nullable().default(null),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const args: { _requested_role: "faculty" | "coordinator" | "dean"; _programme_code?: string } =
      {
        _requested_role: data.role,
      };
    if (data.role === "coordinator" && data.programme) args._programme_code = data.programme;
    const { data: r, error } = await context.supabase.rpc("request_staff_access", args);
    if (error) return asFail(error);
    return r as {
      ok: boolean;
      status?: string;
      role?: string;
      programme?: string;
      code?: string;
      message?: string;
    };
  });

/**
 * Before a coordinator signs up or signs in: is this programme still free? Returns only a
 * yes/no and the public message (never who holds it). "Mine" lets the holder sign in.
 */
export const coordinatorProgrammeStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ programme: z.enum(["DFIS", "CS", "AIDS"]) }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin, clientIp, rateLimit } = await import("./server/context.server");
    if (!(await rateLimit(`coord-status:${clientIp()}`, 60, 60))) {
      return { available: false, mine: false, message: "Too many attempts. Wait a minute." };
    }
    const { data: r, error } = await supabaseAdmin.rpc("coordinator_programme_status", {
      _programme_code: data.programme,
    });
    if (error) return { available: false, mine: false, message: "Could not check the programme." };
    const st = r as { name: string; assigned_to: string | null; pending_for: string | null };
    // Identify the caller (if signed in) without trusting the browser.
    let me: string | null = null;
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      const token = getRequest()
        ?.headers.get("authorization")
        ?.replace(/^Bearer /, "");
      if (token) me = (await supabaseAdmin.auth.getUser(token)).data.user?.id ?? null;
    } catch {
      me = null;
    }
    const holder = st.assigned_to ?? st.pending_for;
    if (!holder) return { available: true, mine: false, message: null };
    if (holder === me) return { available: true, mine: true, message: null };
    return {
      available: false,
      mine: false,
      message: `Programme coordinator for ${st.name} is already assigned.`,
    };
  });

export const startSessionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        subjectId: uuidSchema,
        minutes: z.number().int().min(5).max(480),
        location: z
          .object({
            lat: z.number().finite().min(-90).max(90),
            lng: z.number().finite().min(-180).max(180),
            accuracy: z.number().finite().min(0).nullable(),
          })
          .nullable(),
        classroomId: uuidSchema.nullable().default(null),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const args: {
      _subject_id: string;
      _duration_minutes: number;
      _faculty_lat?: number;
      _faculty_lng?: number;
      _faculty_accuracy_m?: number;
      _classroom_id?: string;
    } = {
      _subject_id: data.subjectId,
      _duration_minutes: data.minutes,
    };
    if (data.location) {
      args._faculty_lat = data.location.lat;
      args._faculty_lng = data.location.lng;
      if (data.location.accuracy !== null) args._faculty_accuracy_m = data.location.accuracy;
    }
    if (data.classroomId) args._classroom_id = data.classroomId;
    const { data: id, error } = await context.supabase.rpc("start_session", args);
    if (error) return asFail(error);
    return { ok: true as const, sessionId: id as string };
  });

export const sessionAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ sessionId: uuidSchema, action: z.enum(["end", "approve"]) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const fn = data.action === "end" ? "end_session" : "approve_session";
    const { error } = await context.supabase.rpc(fn, { _session_id: data.sessionId });
    if (error) return asFail(error);
    return { ok: true as const };
  });

export const decideRebind = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ requestId: uuidSchema, approve: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("decide_rebind", {
      _request_id: data.requestId,
      _approve: data.approve,
    });
    if (error) return asFail(error);
    return { ok: true as const };
  });

export const decideRoleRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ requestId: uuidSchema, approve: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("decide_role_request", {
      _request_id: data.requestId,
      _approve: data.approve,
    });
    if (error) return asFail(error);
    return { ok: true as const };
  });

const rosterRow = z.object({
  enrollment_no: z.string().max(60),
  name: z.string().max(200),
  course: z.string().max(120),
  semester: z.string().max(40),
  subject_codes: z.string().max(500),
});

export const importRosterFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ rows: z.array(rosterRow).min(1).max(5000) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc("import_roster", { _rows: data.rows });
    if (error) return asFail(error);
    return r as {
      ok: boolean;
      message?: string;
      errors?: { row: number; message: string }[];
      rows?: number;
      students_created?: number;
      enrolments_added?: number;
      codes?: { enrollment_no: string; name: string; code: string }[];
    };
  });

export const issueSubjectCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ subjectId: uuidSchema, hours: z.number().int().min(1).max(2160) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc("create_subject_activation_code", {
      _subject_id: data.subjectId,
      _valid_hours: data.hours,
    });
    if (error) return asFail(error);
    return { ok: true as const, ...(r as { id: string; code: string; expires_at: string }) };
  });

export const revokeSubjectCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ codeId: uuidSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("revoke_subject_activation_code", {
      _code_id: data.codeId,
    });
    if (error) return asFail(error);
    return { ok: true as const };
  });

export const issueStudentResetCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ studentId: uuidSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc("issue_student_reset_code", {
      _student_id: data.studentId,
    });
    if (error) return asFail(error);
    return {
      ok: true as const,
      ...(r as { enrollment_no: string; name: string; code: string; expires_at: string }),
    };
  });

export const exportSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ sessionId: uuidSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const [{ data: rows, error }, { data: cfg }] = await Promise.all([
      context.supabase.rpc("session_export", { _session_id: data.sessionId }),
      context.supabase.from("app_settings").select("institution_timezone").single(),
    ]);
    if (error) return asFail(error);
    return {
      ok: true as const,
      rows: rows ?? [],
      timeZone: cfg?.institution_timezone ?? "Asia/Kolkata",
    };
  });

export const updateSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        gpsEnabled: z.boolean(),
        radius: z.number().min(3).max(5000),
        timeZone: z.string().min(1).max(64),
        defaultMinutes: z.number().int().min(5).max(480),
        rateLimit: z.number().int().min(1).max(120),
        staffDomains: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "Invalid domain"),
          )
          .max(20),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("update_settings", {
      _gps_enabled: data.gpsEnabled,
      _gps_default_radius_m: data.radius,
      _institution_timezone: data.timeZone,
      _default_session_minutes: data.defaultMinutes,
      _checkin_rate_limit_per_minute: data.rateLimit,
      _staff_email_domains: data.staffDomains,
    });
    if (error) return asFail(error);
    return { ok: true as const };
  });

export const setClassCodeActivation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ allowed: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("set_class_code_activation", {
      _allowed: data.allowed,
    });
    if (error) return asFail(error);
    return { ok: true as const };
  });

/**
 * Dean access via the DEAN_SETUP_CODE server secret (no SQL needed). The code never reaches
 * the database or the browser bundle; the database grant is service-role only.
 */
export const claimDeanWithSetupCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ code: z.string().trim().min(1).max(200) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, rateLimit } = await import("./server/context.server");
    const { sha256Hex } = await import("./crypto");
    const secret = process.env["DEAN_SETUP_CODE"];
    if (!secret || secret.length < 12) {
      return {
        ok: false as const,
        message:
          "Dean setup is not configured on this server. Ask an existing dean to approve your request.",
      };
    }
    if (!(await rateLimit(`dean-setup:${context.userId}`, 5, 3600))) {
      return { ok: false as const, message: "Too many attempts. Try again in an hour." };
    }
    if ((await sha256Hex(data.code)) !== (await sha256Hex(secret))) {
      return { ok: false as const, message: "That dean setup code is not correct." };
    }
    const { data: r, error } = await supabaseAdmin.rpc("grant_dean_via_setup_code", {
      _user_id: context.userId,
    });
    if (error) return asFail(error);
    const res = r as { ok: boolean; message?: string };
    if (!res.ok)
      return { ok: false as const, message: res.message ?? "Could not grant dean access." };
    return { ok: true as const };
  });

/** Re-capture the class centre for an open GPS session (owner only, precise fix required). */
export const updateSessionLocationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        sessionId: uuidSchema,
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
        accuracy: z.number().finite().min(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc("update_session_location", {
      _session_id: data.sessionId,
      _lat: data.lat,
      _lng: data.lng,
      _accuracy_m: data.accuracy,
    });
    if (error) return asFail(error);
    return { ok: true as const, accuracy: (r as { accuracy_m: number }).accuracy_m };
  });

/** Coordinators and the dean save classroom locations used as GPS centres. */
export const saveClassroomFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        id: uuidSchema.nullable(),
        name: z.string().trim().min(1).max(80),
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
        accuracy: z.number().finite().min(0).nullable(),
        source: z.enum(["device", "manual"]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Every argument is sent (nulls included): PostgREST matches functions by argument names.
    const args = {
      _id: data.id,
      _name: data.name,
      _lat: data.lat,
      _lng: data.lng,
      _accuracy_m: data.accuracy,
      _source: data.source,
    };
    const { error } = await context.supabase.rpc("save_classroom", args as never);
    if (error) return asFail(error);
    return { ok: true as const };
  });

export const archiveClassroomFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ id: uuidSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("archive_classroom", { _id: data.id });
    if (error) return asFail(error);
    return { ok: true as const };
  });
