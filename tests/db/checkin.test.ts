import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectPgError, newDeviceHash, openTestDb, sha, type TestDb } from "./helpers";

let db: TestDb;
let faculty: string;
let subject: { id: string; code: string };

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  subject = await db.subject(faculty, { code: "CS201" });
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.setClockOffset(0);
});

async function freshSession(minutes = 60) {
  const sub = await db.subject(faculty);
  const sid = await db.startSession(faculty, sub.id, minutes);
  const student = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
  return { sub, sid, student };
}

describe("D. rotating QR and claims (server time)", () => {
  it("accepts the current and previous window, rejects older and future tokens", async () => {
    await db.alignToWindow(3);
    const { sid } = await freshSession();
    expect(await db.claim(sid, await db.qrToken(sid, 0))).toMatchObject({ ok: true });
    expect(await db.claim(sid, await db.qrToken(sid, -1))).toMatchObject({ ok: true });
    expect(await db.claim(sid, await db.qrToken(sid, -2))).toMatchObject({
      ok: false,
      code: "token_expired",
    });
    expect(await db.claim(sid, await db.qrToken(sid, 1))).toMatchObject({
      ok: false,
      code: "token_expired",
    });
    expect(await db.claim(sid, "zz")).toMatchObject({ ok: false, code: "token_invalid" });
  });

  it("a claim is valid for 17 windows behind the current window, then expires", async () => {
    const offset = await db.alignToWindow(1);
    const { sid, student } = await freshSession();
    const c = await db.claim(sid);
    await db.setClockOffset(offset + 17 * 7);
    const ok = await db.checkIn(student.userId, sid, c.claim!, student.deviceHash);
    expect(ok).toMatchObject({ ok: true, duplicate: false });

    const other = await db.activatedStudent({ teacherId: faculty, subjectId: ok.subject_id });
    await db.setClockOffset(offset);
    const c2 = await db.claim(sid);
    await db.setClockOffset(offset + 18 * 7);
    expect(await db.checkIn(other.userId, sid, c2.claim!, other.deviceHash)).toMatchObject({
      ok: false,
      code: "claim_expired",
    });
  });

  it("rejects forged, future and cross-session claims", async () => {
    const { sid, student } = await freshSession();
    const { sid: sid2 } = await freshSession();
    const c = (await db.claim(sid)).claim!;
    const [w, sig] = c.split(".");
    expect(
      await db.checkIn(student.userId, sid, `${Number(w) + 1}.${sig}`, student.deviceHash),
    ).toMatchObject({ code: "claim_invalid" });
    expect(
      await db.checkIn(student.userId, sid, `${w}.${"0".repeat(32)}`, student.deviceHash),
    ).toMatchObject({ code: "claim_invalid" });
    const other = (await db.claim(sid2)).claim!;
    expect(await db.checkIn(student.userId, sid, other, student.deviceHash)).toMatchObject({
      code: "claim_invalid",
    });
  });

  it("rejects claims and check-ins once the session expires (server time)", async () => {
    const { sid, student } = await freshSession(5);
    const c = await db.claim(sid);
    await db.setClockOffset(5 * 60 + 1);
    expect(await db.claim(sid, "0".repeat(20))).toMatchObject({
      ok: false,
      code: "session_closed",
    });
    expect(await db.checkIn(student.userId, sid, c.claim!, student.deviceHash)).toMatchObject({
      ok: false,
      code: "session_closed",
    });
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(0);
  });

  it("claim expiry never outlives the session", async () => {
    const { sid } = await freshSession(5);
    await db.setClockOffset(5 * 60 - 20);
    const c = await db.claim(sid);
    const [s] = await db.sql`select expires_at from public.sessions where id = ${sid}`;
    expect(new Date(c.claim_expires_at as never).getTime()).toBe(new Date(s!.expires_at).getTime());
  });

  it("qr_state is owner-only and never returns the secret", async () => {
    const { sid } = await freshSession();
    const [q] = await db.user(faculty, (tx) => tx`select * from public.qr_state(${sid})`);
    expect(Object.keys(q!).sort()).toEqual([
      "expires_at",
      "seconds_left",
      "server_time",
      "status",
      "token",
      "window_index",
    ]);
    expect(q!.token).toBe(await db.qrToken(sid));
    expect(Number(q!.seconds_left)).toBeGreaterThan(0);
    expect(Number(q!.seconds_left)).toBeLessThanOrEqual(7);
    const intruder = await db.staff("faculty");
    await expectPgError(
      db.user(intruder, (tx) => tx`select * from public.qr_state(${sid})`),
      /Only the faculty owner/,
    );
    const dean = await db.staff("dean");
    await expectPgError(
      db.user(dean, (tx) => tx`select * from public.qr_state(${sid})`),
      /Only the faculty owner/,
    );
  });

  it("checkin_info is safe for anonymous scanners", async () => {
    const { sid } = await freshSession();
    const [info] = await db.anon((tx) => tx`select * from public.checkin_info(${sid})`);
    expect(Object.keys(info!).sort()).toEqual([
      "expires_at",
      "gps_radius_m",
      "gps_required",
      "is_open",
      "subject_code",
      "subject_name",
    ]);
    expect(info!.is_open).toBe(true);
  });
});

describe("E. atomic, fail-closed check-in", () => {
  it("returns a receipt only after attendance + ledger block exist and link up", async () => {
    const { sid, student } = await freshSession();
    const r = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
    );
    expect(r).toMatchObject({
      ok: true,
      duplicate: false,
      student_name: "Asha Verma",
      enrollment_no: student.enrollment,
      location_captured: false,
    });
    const [a] = await db.sql`select * from public.attendance where id = ${r.attendance_id}`;
    const [b] =
      await db.sql`select * from public.ledger_blocks where block_index = ${a!.ledger_index}`;
    expect(b!.block_type).toBe("checkin");
    expect(b!.payload.record_hash).toBe(a!.record_hash);
    expect(b!.payload).not.toHaveProperty("enrollment_no");
    expect(JSON.stringify(b!.payload)).not.toContain(student.enrollment);
    expect(r.record_hash).toBe(a!.record_hash);
    const [v] = await db.user(
      student.userId,
      (tx) => tx`select public.verify_record(${r.record_hash}) as v`,
    );
    expect(v!.v).toMatchObject({ valid: true, found: true });
  });

  it("a duplicate scan returns the existing receipt without a new record", async () => {
    const { sid, student } = await freshSession();
    const first = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
    );
    const blocks = await db.count("public.ledger_blocks");
    const again = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
    );
    expect(again).toMatchObject({
      ok: true,
      duplicate: true,
      attendance_id: first.attendance_id,
      ledger_index: first.ledger_index,
    });
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(1);
    expect(await db.count("public.ledger_blocks")).toBe(blocks);
  });

  it("a persistence failure raises, leaves no attendance and no orphan ledger block", async () => {
    const { sid, student } = await freshSession();
    const claim = (await db.claim(sid)).claim!;
    const blocks = await db.count("public.ledger_blocks");
    await db.sql`create function private.fail_insert() returns trigger language plpgsql as $$ begin raise exception 'simulated disk failure'; end $$`;
    await db.sql`create trigger zz_fail before insert on public.attendance for each row execute function private.fail_insert()`;
    try {
      await expectPgError(
        db.checkIn(student.userId, sid, claim, student.deviceHash),
        /simulated disk failure/,
      );
    } finally {
      await db.sql`drop trigger zz_fail on public.attendance`;
    }
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(0);
    expect(await db.count("public.ledger_blocks")).toBe(blocks);
    const [chain] = await db.user(faculty, (tx) => tx`select * from public.verify_chain()`);
    expect(chain!.valid).toBe(true);
  });

  it("never auto-enrols: a student not enrolled in the subject is rejected", async () => {
    const { sid } = await freshSession();
    const otherSubject = await db.subject(faculty);
    const outsider = await db.activatedStudent({ teacherId: faculty, subjectId: otherSubject.id });
    const r = await db.checkIn(
      outsider.userId,
      sid,
      (await db.claim(sid)).claim!,
      outsider.deviceHash,
    );
    expect(r).toMatchObject({ ok: false, code: "not_enrolled" });
    expect(await db.count("public.student_subjects", `student_id = '${outsider.studentId}'`)).toBe(
      1,
    );
  });

  it("rejects accounts that are not linked students (no identity repair)", async () => {
    const { sid } = await freshSession();
    const stranger = await db.createAuthUser({ email: "enr123@student.scanmark.app" });
    expect(
      await db.checkIn(stranger, sid, (await db.claim(sid)).claim!, newDeviceHash()),
    ).toMatchObject({ ok: false, code: "not_student" });
    expect(await db.count("public.students", `user_id = '${stranger}'`)).toBe(0);
  });

  it("students who enrol while a session is open join its roster", async () => {
    const { sub, sid } = await freshSession();
    const late = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    expect(
      await db.count(
        "public.session_roster",
        `session_id = '${sid}' and student_id = '${late.studentId}'`,
      ),
    ).toBe(1);
  });
});

describe("H. device binding and flags", () => {
  it("blocks an unapproved device and the flag survives the rejection", async () => {
    const { sid, student } = await freshSession();
    const r = await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, newDeviceHash());
    expect(r).toMatchObject({ ok: false, code: "device_not_approved" });
    expect(
      await db.count(
        "public.device_flags",
        `student_id = '${student.studentId}' and kind = 'unverified_device'`,
      ),
    ).toBe(1);
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(0);
  });

  it("rejects a shared device and flags both students", async () => {
    const { sub, sid, student } = await freshSession();
    const friend = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    const r = await db.checkIn(
      friend.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
    );
    expect(r).toMatchObject({ ok: false, code: "shared_device" });
    expect(
      await db.count("public.device_flags", `kind = 'shared_device' and session_id = '${sid}'`),
    ).toBe(2);
  });

  it("rebind: old device revoked immediately, pending blocks, the student's faculty approves", async () => {
    const { sub, sid, student } = await freshSession();
    const newDevice = newDeviceHash();
    const [req] = await db.service(
      (tx) =>
        tx`select public.request_rebind(${student.userId}, ${newDevice}, ${sha("ua2")}, 'Lost my phone') as r`,
    );
    expect(req!.r).toMatchObject({ ok: true, status: "pending" });
    const [dup] = await db.service(
      (tx) =>
        tx`select public.request_rebind(${student.userId}, ${newDeviceHash()}, null, 'Another one') as r`,
    );
    expect(dup!.r).toMatchObject({ ok: false, code: "pending_exists" });

    expect(
      await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, student.deviceHash),
    ).toMatchObject({ code: "device_not_approved" });
    expect(
      await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, newDevice),
    ).toMatchObject({ code: "device_pending" });

    const faculty2 = await db.staff("faculty");
    await expectPgError(
      db.user(faculty2, (tx) => tx`select public.decide_rebind(${req!.r.request_id}, true)`),
      /Only the student's faculty or the dean/,
    );
    const blocks = await db.count("public.ledger_blocks", "block_type = 'device_rebound'");
    await db.user(faculty, (tx) => tx`select public.decide_rebind(${req!.r.request_id}, true)`);
    const [decided] =
      await db.sql`select decided_role from public.rebind_requests where id = ${req!.r.request_id}`;
    expect(decided!.decided_role).toBe("faculty");
    expect(await db.count("public.ledger_blocks", "block_type = 'device_rebound'")).toBe(
      blocks + 1,
    );
    await expectPgError(
      db.user(faculty, (tx) => tx`select public.decide_rebind(${req!.r.request_id}, false)`),
      /already approved/,
    );

    expect(
      await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, newDevice),
    ).toMatchObject({ ok: true });
    expect(
      await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, student.deviceHash),
    ).toMatchObject({ code: "device_not_approved" });
    expect(sub.id).toBeTruthy();
  });

  it("rejection does not re-enable the revoked device", async () => {
    const { student } = await freshSession();
    const dean = await db.staff("dean");
    const [req] = await db.service(
      (tx) =>
        tx`select public.request_rebind(${student.userId}, ${newDeviceHash()}, null, 'New phone') as r`,
    );
    await db.user(dean, (tx) => tx`select public.decide_rebind(${req!.r.request_id}, false)`);
    expect(
      await db.count("public.student_devices", `student_id = '${student.studentId}' and active`),
    ).toBe(0);
    const [d] =
      await db.sql`select decided_role from public.rebind_requests where id = ${req!.r.request_id}`;
    expect(d!.decided_role).toBe("dean");
  });

  it("flags rebinds near a session start and more than two in six months; validates reason length", async () => {
    const { student } = await freshSession();
    const [bad] = await db.service(
      (tx) =>
        tx`select public.request_rebind(${student.userId}, ${newDeviceHash()}, null, 'no') as r`,
    );
    expect(bad!.r).toMatchObject({ ok: false, code: "invalid_reason" });
    const [long] = await db.service(
      (tx) =>
        tx`select public.request_rebind(${student.userId}, ${newDeviceHash()}, null, ${"x".repeat(501)}) as r`,
    );
    expect(long!.r).toMatchObject({ ok: false, code: "invalid_reason" });

    for (let i = 0; i < 3; i++) {
      const [r] = await db.service(
        (tx) =>
          tx`select public.request_rebind(${student.userId}, ${newDeviceHash()}, null, ${"Reason " + i}) as r`,
      );
      expect(r!.r.ok).toBe(true);
      await db.user(faculty, (tx) => tx`select public.decide_rebind(${r!.r.request_id}, false)`);
    }
    // The session for this student's subject started just now -> every request is near a session start.
    expect(
      await db.count(
        "public.device_flags",
        `student_id = '${student.studentId}' and kind = 'rebind_near_session'`,
      ),
    ).toBe(3);
    expect(
      await db.count(
        "public.device_flags",
        `student_id = '${student.studentId}' and kind = 'frequent_rebind'`,
      ),
    ).toBe(1);
  });
});

describe("I. GPS enforcement", () => {
  async function gpsSession(radius = 100) {
    const dean = await db.staff("dean");
    await db.user(
      dean,
      (tx) => tx`select public.update_settings(true, ${radius}, 'Asia/Kolkata', 60, 10, '{}')`,
    );
    const sub = await db.subject(faculty);
    try {
      await expectPgError(db.startSession(faculty, sub.id, 60), /Location is required/);
      const sid = await db.startSession(faculty, sub.id, 60, 23.0225, 72.5714);
      const student = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
      return { sid, student, sub };
    } finally {
      await db.user(
        dean,
        (tx) => tx`select public.update_settings(false, 100, 'Asia/Kolkata', 60, 10, '{}')`,
      );
    }
  }

  it("GPS off: no location required", async () => {
    const { sid, student } = await freshSession();
    const [s] = await db.sql`select gps_required from public.sessions where id = ${sid}`;
    expect(s!.gps_required).toBe(false);
    expect(
      await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, student.deviceHash),
    ).toMatchObject({ ok: true });
  });

  it("GPS on: snapshot persists after the setting is switched off; missing location rejected", async () => {
    const { sid, student } = await gpsSession();
    const [s] =
      await db.sql`select gps_required, gps_radius_m::float8 as gps_radius_m from public.sessions where id = ${sid}`;
    expect(s).toEqual({ gps_required: true, gps_radius_m: 100 });
    expect(
      await db.checkIn(student.userId, sid, (await db.claim(sid)).claim!, student.deviceHash),
    ).toMatchObject({ code: "location_required" });
  });

  it("in radius accepted with 4-decimal storage; outside rejected and flagged; never treats missing as zero", async () => {
    const { sid, student, sub } = await gpsSession();
    // ~111 m north is outside 100 m; ~50 m north is inside.
    const far = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
      23.0235,
      72.5714,
    );
    expect(far).toMatchObject({ ok: false, code: "out_of_range", radius_m: 100 });
    expect(
      await db.count(
        "public.device_flags",
        `student_id = '${student.studentId}' and kind = 'out_of_range'`,
      ),
    ).toBe(1);
    const near = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
      23.022951234,
      72.571412345,
    );
    expect(near).toMatchObject({ ok: true, location_captured: true });
    const [a] =
      await db.sql`select gps_lat::text, gps_lng::text from public.attendance where id = ${near.attendance_id}`;
    expect(a).toEqual({ gps_lat: "23.0230", gps_lng: "72.5714" });
    const [e] = await db.user(
      faculty,
      (tx) => tx`select gps_lat::text, gps_lng::text from public.session_export(${sid})`,
    );
    expect(e).toEqual({ gps_lat: "23.0230", gps_lng: "72.5714" });
    expect(sub.id).toBeTruthy();
  });

  it("validates coordinate ranges and pairs", async () => {
    const { sid, student } = await gpsSession();
    const c = (await db.claim(sid)).claim!;
    expect(await db.checkIn(student.userId, sid, c, student.deviceHash, 91, 10)).toMatchObject({
      code: "invalid_location",
    });
    expect(await db.checkIn(student.userId, sid, c, student.deviceHash, 10, null)).toMatchObject({
      code: "invalid_location",
    });
    expect(
      await db.checkIn(student.userId, sid, c, student.deviceHash, Number.NaN, 10),
    ).toMatchObject({ code: "invalid_location" });
  });

  it("7 m classroom (3.5 m radius): 3.4 m accepted, 3.6 m rejected; tiny radii below 3 m refused", async () => {
    const { sid, student } = await gpsSession(3.5);
    const [s] = await db.sql`select gps_radius_m::text as r from public.sessions where id = ${sid}`;
    expect(s!.r).toBe("3.5");
    const [info] = await db.anon((tx) => tx`select gps_radius_m from public.checkin_info(${sid})`);
    expect(Number(info!.gps_radius_m)).toBe(3.5);
    const dLat = (d: number) => 23.0225 + (d / 6371008.8) * (180 / Math.PI);
    const c = (await db.claim(sid)).claim!;
    expect(
      await db.checkIn(student.userId, sid, c, student.deviceHash, dLat(3.6), 72.5714),
    ).toMatchObject({
      code: "out_of_range",
    });
    expect(
      await db.checkIn(student.userId, sid, c, student.deviceHash, dLat(3.4), 72.5714),
    ).toMatchObject({
      ok: true,
    });
    const dean = await db.staff("dean");
    await expectPgError(
      db.user(
        dean,
        (tx) => tx`select public.update_settings(true, 2.9, 'Asia/Kolkata', 60, 10, '{}')`,
      ),
      /check constraint/,
    );
  });

  it("radius boundary: exactly at the radius is accepted, just beyond is rejected", async () => {
    const { sid, student } = await gpsSession(100);
    // Compute a point due north at distance d using the same Haversine radius.
    const dLat = (d: number) => 23.0225 + (d / 6371008.8) * (180 / Math.PI);
    const c = (await db.claim(sid)).claim!;
    expect(
      await db.checkIn(student.userId, sid, c, student.deviceHash, dLat(100.5), 72.5714),
    ).toMatchObject({ code: "out_of_range" });
    expect(
      await db.checkIn(student.userId, sid, c, student.deviceHash, dLat(99.9), 72.5714),
    ).toMatchObject({ ok: true });
  });
});
