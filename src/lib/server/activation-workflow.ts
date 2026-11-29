/**
 * Student activation spans two services that cannot share a transaction: Supabase Auth
 * (account creation) and PostgreSQL (student row, role, enrolment, device). The workflow:
 *
 *   1. precheck   — validate enrollment + code in the database without consuming anything,
 *                   so invalid attempts never create Auth users;
 *   2. createUser — create the Auth account (login handle is an internal, non-deliverable
 *                   address; students sign in with enrollment + password);
 *   3. finalize   — one database transaction re-validates under row locks and writes
 *                   student/role/enrolment/device; idempotent for the same Auth user;
 *   4. compensate — if finalisation rejects or fails, delete the new Auth user, but only
 *                   when the database confirms it owns nothing (activation_orphan).
 *
 * Dependencies are injected so the failure paths are unit-tested (tests/unit/activation.test.ts).
 */

export type DbResult =
  { ok: true; [k: string]: unknown } | { ok: false; code: string; message: string };

export type ActivationDeps = {
  precheck(enrollment: string, code: string): Promise<DbResult>;
  createUser(email: string, password: string): Promise<{ id: string } | { error: string }>;
  finalize(args: {
    userId: string;
    enrollment: string;
    code: string;
    name: string;
    course: string;
    semester: string;
    deviceHash: string;
    uaHash: string;
  }): Promise<DbResult>;
  isOrphan(userId: string): Promise<boolean>;
  deleteUser(userId: string): Promise<void>;
  newLoginEmail(): string;
  log?(message: string, detail?: unknown): void;
};

export type ActivationInput = {
  enrollment: string;
  code: string;
  name: string;
  course: string;
  semester: string;
  password: string;
  deviceHash: string;
  uaHash: string;
};

export type ActivationOutcome =
  | { ok: true; studentId: string }
  | { ok: false; code: string; message: string; cleanupFailed?: boolean };

async function compensate(deps: ActivationDeps, userId: string): Promise<boolean> {
  try {
    if (await deps.isOrphan(userId)) {
      await deps.deleteUser(userId);
    }
    return true;
  } catch (e) {
    deps.log?.("activation compensation failed; orphan Auth user left for cleanup", {
      userId,
      error: String(e),
    });
    return false;
  }
}

export async function runActivation(
  deps: ActivationDeps,
  input: ActivationInput,
): Promise<ActivationOutcome> {
  const pre = await deps.precheck(input.enrollment, input.code);
  if (!pre.ok) return { ok: false, code: pre.code, message: pre.message };

  const created = await deps.createUser(deps.newLoginEmail(), input.password);
  if ("error" in created) {
    return {
      ok: false,
      code: "auth_failed",
      message: "Could not create your login. Please try again.",
    };
  }

  let fin: DbResult;
  try {
    fin = await deps.finalize({ userId: created.id, ...input });
  } catch (e) {
    deps.log?.("activation finalize threw", String(e));
    const cleaned = await compensate(deps, created.id);
    return {
      ok: false,
      code: "temporary_failure",
      message: "Activation could not be completed. Nothing was saved; please try again.",
      ...(cleaned ? {} : { cleanupFailed: true }),
    };
  }

  if (!fin.ok) {
    const cleaned = await compensate(deps, created.id);
    return {
      ok: false,
      code: fin.code,
      message: fin.message,
      ...(cleaned ? {} : { cleanupFailed: true }),
    };
  }
  return { ok: true, studentId: String(fin["student_id"]) };
}
