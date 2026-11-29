import { describe, expect, it, vi } from "vitest";
import { runActivation, type ActivationDeps } from "@/lib/server/activation-workflow";

const input = {
  enrollment: "0021FS001",
  code: "ABCD-EFGH",
  name: "Asha Verma",
  course: "M.Sc",
  semester: "1",
  password: "longpassword",
  deviceHash: "d".repeat(64),
  uaHash: "u".repeat(64),
};

function deps(over: Partial<ActivationDeps> = {}): ActivationDeps & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    precheck: vi.fn(async () => ({ ok: true as const })),
    createUser: vi.fn(async () => ({ id: "user-1" })),
    finalize: vi.fn(async () => ({ ok: true as const, student_id: "st-1" })),
    isOrphan: vi.fn(async () => true),
    deleteUser: vi.fn(async (id: string) => {
      deleted.push(id);
    }),
    newLoginEmail: () => "stu-x@students.scanmark.invalid",
    ...over,
  };
}

describe("activation workflow", () => {
  it("never creates an Auth user when the precheck rejects", async () => {
    const d = deps({
      precheck: vi.fn(async () => ({ ok: false as const, code: "invalid_code", message: "bad" })),
    });
    expect(await runActivation(d, input)).toEqual({
      ok: false,
      code: "invalid_code",
      message: "bad",
    });
    expect(d.createUser).not.toHaveBeenCalled();
  });

  it("succeeds when every step succeeds", async () => {
    const d = deps();
    expect(await runActivation(d, input)).toEqual({ ok: true, studentId: "st-1" });
    expect(d.deleted).toEqual([]);
  });

  it("deletes the new Auth user when finalisation rejects (e.g. a race claimed the code)", async () => {
    const d = deps({
      finalize: vi.fn(async () => ({ ok: false as const, code: "code_used", message: "used" })),
    });
    expect(await runActivation(d, input)).toMatchObject({ ok: false, code: "code_used" });
    expect(d.deleted).toEqual(["user-1"]);
  });

  it("compensates when finalisation throws (database unavailable)", async () => {
    const d = deps({
      finalize: vi.fn(async () => {
        throw new Error("connection reset");
      }),
    });
    expect(await runActivation(d, input)).toMatchObject({ ok: false, code: "temporary_failure" });
    expect(d.deleted).toEqual(["user-1"]);
  });

  it("never deletes an Auth user that the database says owns data", async () => {
    const d = deps({
      finalize: vi.fn(async () => {
        throw new Error("timeout after commit");
      }),
      isOrphan: vi.fn(async () => false),
    });
    expect(await runActivation(d, input)).toMatchObject({ ok: false, code: "temporary_failure" });
    expect(d.deleted).toEqual([]);
  });

  it("reports when compensation itself fails", async () => {
    const d = deps({
      finalize: vi.fn(async () => ({ ok: false as const, code: "device_in_use", message: "x" })),
      deleteUser: vi.fn(async () => {
        throw new Error("auth down");
      }),
    });
    expect(await runActivation(d, input)).toMatchObject({
      ok: false,
      code: "device_in_use",
      cleanupFailed: true,
    });
  });

  it("does not leak Auth error details", async () => {
    const d = deps({
      createUser: vi.fn(async () => ({
        error: "duplicate key value violates unique constraint users_email_key",
      })),
    });
    expect(await runActivation(d, input)).toEqual({
      ok: false,
      code: "auth_failed",
      message: "Could not create your login. Please try again.",
    });
  });
});
