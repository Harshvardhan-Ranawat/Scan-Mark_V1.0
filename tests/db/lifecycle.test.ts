/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed JSON results in assertions */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectPgError, openTestDb, type TestDb } from "./helpers";

let db: TestDb;
let faculty: string;
let dean: string;

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  dean = await db.staff("dean");
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.setClockOffset(0);
});

describe("F. concurrency (real parallel connections)", () => {
  it("parallel repeated check-ins create exactly one attendance row and one checkin block", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id);
    const st = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    const claim = (await db.claim(sid)).claim!;
    const before = await db.count("public.ledger_blocks", "block_type = 'checkin'");
    const results = await Promise.all(
      Array.from({ length: 10 }, () => db.checkIn(st.userId, sid, claim, st.deviceHash)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.duplicate === false)).toHaveLength(1);
    expect(new Set(results.map((r) => r.attendance_id)).size).toBe(1);
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(1);
    expect(await db.count("public.ledger_blocks", "block_type = 'checkin'")).toBe(before + 1);
  });

  it("many different students in parallel keep both hash chains valid", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id);
    const students = [];
    for (let i = 0; i < 15; i++)
      students.push(await db.activatedStudent({ teacherId: faculty, subjectId: sub.id }));
    const claim = (await db.claim(sid)).claim!;
    const results = await Promise.all(
      students.map((s) => db.checkIn(s.userId, sid, claim, s.deviceHash)),
    );
    expect(results.every((r) => r.ok && r.duplicate === false)).toBe(true);
    const [chain] = await db.user(faculty, (tx) => tx`select * from public.verify_chain()`);
    expect(chain!.valid).toBe(true);
    // Attendance chain: each prev_hash is the previous row's record_hash, by block_no.
    const rows =
      await db.sql`select record_hash, prev_hash from public.attendance order by block_no`;
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.prev_hash).toBe(rows[i - 1]!.record_hash);
    for (const r of results) {
      const [v] = await db.user(
        faculty,
        (tx) => tx`select public.verify_record(${r.record_hash}) as v`,
      );
      expect(v!.v.valid).toBe(true);
    }
  });

  it("parallel End and check-ins: nothing is recorded after the committed closure", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id);
    const students = [];
    for (let i = 0; i < 12; i++)
      students.push(await db.activatedStudent({ teacherId: faculty, subjectId: sub.id }));
    const claim = (await db.claim(sid)).claim!;
    const ops: Promise<unknown>[] = students.map((s) =>
      db.checkIn(s.userId, sid, claim, s.deviceHash),
    );
    ops.splice(
      6,
      0,
      db.user(faculty, (tx) => tx`select public.end_session(${sid})`),
    );
    const out = await Promise.all(ops);
    const checkins = out.filter((_, i) => i !== 6) as Record<string, any>[];
    for (const r of checkins) expect(r.ok === true || r.code === "session_closed").toBe(true);
    const [s] = await db.sql`select status, finalized_at from public.sessions where id = ${sid}`;
    expect(s!.status).toBe("finalized");
    const [late] =
      await db.sql`select count(*)::int as n from public.attendance where session_id = ${sid} and marked_at > ${s!.finalized_at}`;
    expect(late!.n).toBe(0);
    // The finalised block records exactly the attendance committed before closure.
    const [blk] =
      await db.sql`select payload from public.ledger_blocks where block_type = 'session_finalized' and payload->>'session_id' = ${sid}`;
    expect(Number(blk!.payload.present_count)).toBe(checkins.filter((r) => r.ok).length);
    expect(await db.count("public.attendance", `session_id = '${sid}'`)).toBe(
      checkins.filter((r) => r.ok).length,
    );
  });

  it("concurrent starts return the same open session", async () => {
    const sub = await db.subject(faculty);
    const ids = await Promise.all(
      Array.from({ length: 6 }, () => db.startSession(faculty, sub.id)),
    );
    expect(new Set(ids).size).toBe(1);
    expect(await db.count("public.sessions", `subject_id = '${sub.id}' and status = 'open'`)).toBe(
      1,
    );
  });
});

describe("G/L (database part). faculty End -> dean Approve keeps attendance", () => {
  it("open -> finalized -> approved with signed blocks; student stays present", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id);
    const present = await db.activatedStudent({
      teacherId: faculty,
      subjectId: sub.id,
      name: "Present Student",
    });
    const absent = await db.activatedStudent({
      teacherId: faculty,
      subjectId: sub.id,
      name: "Absent Student",
    });
    await db.checkIn(present.userId, sid, (await db.claim(sid)).claim!, present.deviceHash);

    await expectPgError(
      db.user(dean, (tx) => tx`select public.end_session(${sid})`),
      /faculty owner/,
    );
    await expectPgError(
      db.user(dean, (tx) => tx`select public.approve_session(${sid})`),
      /Session is open, expected finalized/,
    );
    await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
    await expectPgError(
      db.user(faculty, (tx) => tx`select public.approve_session(${sid})`),
      /Only the dean/,
    );
    await db.user(dean, (tx) => tx`select public.approve_session(${sid})`);
    await expectPgError(
      db.user(dean, (tx) => tx`select public.approve_session(${sid})`),
      /Session is approved, expected finalized/,
    );
    const [ratify] =
      await db.sql`select count(*)::int as n from pg_proc where proname = 'ratify_session'`;
    expect(ratify!.n).toBe(0);

    const blocks = await db.sql`
      select block_type, signer_role, signer_user_id from public.ledger_blocks
      where payload->>'session_id' = ${sid} and block_type like 'session_%' order by block_index`;
    expect(blocks.map((b) => [b.block_type, b.signer_role])).toEqual([
      ["session_finalized", "faculty"],
      ["session_approved", "dean"],
    ]);
    expect(blocks.map((b) => b.signer_user_id)).toEqual([faculty, dean]);

    const exported = await db.user(
      faculty,
      (tx) => tx`select student_name, effective_status from public.session_export(${sid})`,
    );
    expect(exported).toEqual([{ student_name: "Present Student", effective_status: "present" }]);
    const absentees = await db.user(
      faculty,
      (tx) => tx`select name from public.session_absentees(${sid})`,
    );
    expect(absentees.map((a) => a.name)).toEqual(["Absent Student"]);
    expect(absent.studentId).toBeTruthy();
  });

  it("direct status/timing edits are rejected even for privileged connections", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id);
    await expectPgError(
      db.user(
        faculty,
        (tx) => tx`update public.sessions set status = 'ratified' where id = ${sid}`,
      ),
      /permission denied/,
    );
    await expectPgError(
      db.sql`update public.sessions set status = 'finalized' where id = ${sid}`,
      /only through the attendance workflow/,
    );
    await expectPgError(
      db.sql`update public.sessions set expires_at = now() + interval '9 hours' where id = ${sid}`,
      /only through the attendance workflow/,
    );
    await expectPgError(db.sql`delete from public.sessions where id = ${sid}`, /cannot be deleted/);
  });

  it("expired sessions finalise with a system signer, and a new session can start", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id, 5);
    await db.setClockOffset(5 * 60 + 5);
    const [n] = await db.service((tx) => tx`select public.finalize_expired_sessions() as n`);
    expect(Number(n!.n)).toBeGreaterThanOrEqual(1);
    const [s] =
      await db.sql`select status, finalized_reason, finalized_by from public.sessions where id = ${sid}`;
    expect(s).toEqual({ status: "finalized", finalized_reason: "expired", finalized_by: null });
    const [b] =
      await db.sql`select signer_role, signer_user_id from public.ledger_blocks where block_type = 'session_finalized' and payload->>'session_id' = ${sid}`;
    expect(b).toEqual({ signer_role: "system", signer_user_id: null });
    const sid2 = await db.startSession(faculty, sub.id, 5);
    expect(sid2).not.toBe(sid);
  });

  it("an expired-but-unfinalised session is finalised when the owner opens the QR", async () => {
    const sub = await db.subject(faculty);
    const sid = await db.startSession(faculty, sub.id, 5);
    await db.setClockOffset(301);
    const [q] = await db.user(faculty, (tx) => tx`select * from public.qr_state(${sid})`);
    expect(q).toMatchObject({ status: "finalized", token: null });
  });

  it("N. session duration bounds 5..480 minutes", async () => {
    const sub = await db.subject(faculty);
    await expectPgError(db.startSession(faculty, sub.id, 4), /between 5 and 480/);
    await expectPgError(db.startSession(faculty, sub.id, 481), /between 5 and 480/);
    const a = await db.startSession(faculty, sub.id, 5);
    await db.user(faculty, (tx) => tx`select public.end_session(${a})`);
    const b = await db.startSession(faculty, sub.id, 480);
    const [s] =
      await db.sql`select extract(epoch from expires_at - started_at)::int as secs from public.sessions where id = ${b}`;
    expect(s!.secs).toBe(480 * 60);
  });

  it("only the subject's faculty owner can start sessions", async () => {
    const sub = await db.subject(faculty);
    const other = await db.staff("faculty");
    await expectPgError(db.startSession(other, sub.id), /own subjects/);
    await expectPgError(db.startSession(dean, sub.id), /Only faculty/);
  });
});

describe("percentages", () => {
  it("excludes open sessions, counts roster sessions only, N/A with zero completed, 74 vs 75", async () => {
    const sub = await db.subject(faculty);
    const st = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    const stats = async () => {
      const rows = await db.user(
        st.userId,
        (tx) => tx`select stats from public.my_subject_stats() where subject_id = ${sub.id}`,
      );
      return rows[0]!.stats as {
        completed_sessions: number;
        attended_sessions: number;
        percent: number | null;
        live_sessions: number;
      };
    };
    expect((await stats()).percent).toBeNull();

    // Run 100 completed sessions quickly by direct, workflow-equivalent steps: attend 74, then check.
    const run = async (attend: boolean) => {
      const sid = await db.startSession(faculty, sub.id, 5);
      if (attend) await db.checkIn(st.userId, sid, (await db.claim(sid)).claim!, st.deviceHash);
      await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
    };
    for (let i = 0; i < 100; i++) await run(i < 74);
    let s = await stats();
    expect(s).toMatchObject({ completed_sessions: 100, attended_sessions: 74, percent: 74 });
    expect(s.percent! < 75).toBe(true);

    // An open session with the student present does not change the completed percentage.
    const live = await db.startSession(faculty, sub.id, 5);
    await db.checkIn(st.userId, live, (await db.claim(live)).claim!, st.deviceHash);
    s = await stats();
    expect(s).toMatchObject({ percent: 74, live_sessions: 1 });
    await db.user(faculty, (tx) => tx`select public.end_session(${live})`);
    s = await stats();
    expect(s).toMatchObject({ completed_sessions: 101, attended_sessions: 75 });

    // 75 of 100 exactly for a second student: no warning (percent == 75).
    const sub2 = await db.subject(faculty);
    const st2 = await db.activatedStudent({ teacherId: faculty, subjectId: sub2.id });
    for (let i = 0; i < 4; i++) {
      const sid = await db.startSession(faculty, sub2.id, 5);
      if (i < 3) await db.checkIn(st2.userId, sid, (await db.claim(sid)).claim!, st2.deviceHash);
      await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
    }
    const [r] = await db.user(
      st2.userId,
      (tx) => tx`select stats from public.my_subject_stats() where subject_id = ${sub2.id}`,
    );
    expect(r!.stats).toMatchObject({ completed_sessions: 4, attended_sessions: 3, percent: 75 });
  }, 120000);
});
