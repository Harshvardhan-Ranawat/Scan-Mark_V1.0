import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newDeviceHash, openTestDb, type TestDb } from "./helpers";

// Scenarios from the ScanMark device-binding specification.
let db: TestDb;
let faculty: string;
let subjectId: string;

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  subjectId = (await db.subject(faculty)).id;
});
afterAll(async () => {
  await db.close();
});

const flags = async (studentId: string, kind: string) =>
  db.count("public.device_flags", `student_id = '${studentId}' and kind = '${kind}'`);

async function rebind(userId: string, deviceHash: string) {
  const [r] = await db.service(
    (tx) => tx`select public.request_rebind(${userId}, ${deviceHash}, null, 'New phone') as r`,
  );
  // The student's own faculty approves the change.
  await db.user(faculty, (tx) => tx`select public.decide_rebind(${r!.r.request_id}, true)`);
}

describe("device binding: 1 student = 1 device, 1 device = 1 check-in per session", () => {
  it("Check 1: a student cannot check in from a browser that is not their approved device", async () => {
    const sid = await db.startSession(faculty, subjectId);
    const a = await db.activatedStudent({ teacherId: faculty, subjectId });
    // e.g. the same student signing in from a second browser (Brave) or a friend's laptop
    const r = await db.checkIn(a.userId, sid, (await db.claim(sid)).claim!, newDeviceHash());
    expect(r).toMatchObject({ ok: false, code: "device_not_approved" });
    expect(await flags(a.studentId, "unverified_device")).toBe(1);
    await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
  });

  it("Check 2: signing in to friends' accounts on your own phone is rejected and flags both", async () => {
    const sid = await db.startSession(faculty, subjectId);
    const a = await db.activatedStudent({ teacherId: faculty, subjectId });
    const friends = [
      await db.activatedStudent({ teacherId: faculty, subjectId }),
      await db.activatedStudent({ teacherId: faculty, subjectId }),
      await db.activatedStudent({ teacherId: faculty, subjectId }),
    ];
    expect(
      await db.checkIn(a.userId, sid, (await db.claim(sid)).claim!, a.deviceHash),
    ).toMatchObject({ ok: true });
    for (const f of friends) {
      const r = await db.checkIn(f.userId, sid, (await db.claim(sid)).claim!, a.deviceHash);
      expect(r).toMatchObject({ ok: false, code: "shared_device" });
      expect(await flags(f.studentId, "shared_device")).toBe(1);
    }
    expect(await flags(a.studentId, "shared_device")).toBe(3);
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(1);
    await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
  });

  it("Check 3: a device already used for one student's check-in cannot check in another student in the same session", async () => {
    const sid = await db.startSession(faculty, subjectId);
    const a = await db.activatedStudent({ teacherId: faculty, subjectId });
    const b = await db.activatedStudent({ teacherId: faculty, subjectId });
    const phone = a.deviceHash;
    expect(await db.checkIn(a.userId, sid, (await db.claim(sid)).claim!, phone)).toMatchObject({
      ok: true,
    });
    // Mid-class, A moves to another browser and the phone is re-approved for B.
    await rebind(a.userId, newDeviceHash());
    await rebind(b.userId, phone);
    const r = await db.checkIn(b.userId, sid, (await db.claim(sid)).claim!, phone);
    expect(r).toMatchObject({ ok: false, code: "shared_device" });
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(1);
    // Rebinds requested right after the session started were flagged.
    expect(await flags(a.studentId, "rebind_near_session")).toBe(1);
    expect(await flags(b.studentId, "rebind_near_session")).toBe(1);
    await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
  });
});
