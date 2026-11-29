/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed JSON results in assertions */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPgError, openTestDb, type TestDb } from "./helpers";

let db: TestDb;
let faculty: string;
let otherFaculty: string;
let dean2: string;
let dean: string;
let sid: string;
let subjectId: string;
let alice: Awaited<ReturnType<TestDb["activatedStudent"]>>;
let bob: Awaited<ReturnType<TestDb["activatedStudent"]>>;
let aliceReceipt: Record<string, any>;

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  otherFaculty = await db.staff("faculty");
  dean2 = await db.staff("dean");
  dean = await db.staff("dean");
  const sub = await db.subject(faculty);
  subjectId = sub.id;
  sid = await db.startSession(faculty, sub.id);
  alice = await db.activatedStudent({
    teacherId: faculty,
    subjectId: sub.id,
    name: "Alice Student",
  });
  bob = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id, name: "Bob Student" });
  aliceReceipt = await db.checkIn(
    alice.userId,
    sid,
    (await db.claim(sid)).claim!,
    alice.deviceHash,
  );
  await db.checkIn(bob.userId, sid, (await db.claim(sid)).claim!, bob.deviceHash);
});
afterAll(async () => {
  await db.close();
});

describe("K. immutable, verifiable ledger", () => {
  it("rejects UPDATE, DELETE and TRUNCATE on ledger and attendance, even for the owner", async () => {
    for (const t of ["public.ledger_blocks", "public.attendance"]) {
      await expectPgError(
        db.sql.unsafe(
          `update ${t} set ${t.endsWith("blocks") ? "signer_role = 'dean'" : "student_name = 'X'"}`,
        ),
        /append-only/,
      );
      await expectPgError(db.sql.unsafe(`delete from ${t}`), /append-only/);
      await expectPgError(db.sql.unsafe(`truncate ${t} cascade`), /append-only/);
    }
    await expectPgError(
      db.service((tx) => tx`delete from public.ledger_blocks`),
      /permission denied/,
    );
    await expectPgError(
      db.user(dean, (tx) => tx`insert into public.ledger_blocks (block_index) values (999)`),
      /permission denied/,
    );
    await expectPgError(
      db.user(
        alice.userId,
        (tx) => tx`insert into public.attendance (id) values (gen_random_uuid())`,
      ),
      /permission denied/,
    );
  });

  it("verify_chain detects tampering on an isolated disposable copy", async () => {
    const copy = await openTestDb();
    try {
      // Reproduce real blocks in the disposable database, then tamper with triggers disabled there only.
      const f = await copy.staff("faculty");
      const sub = await copy.subject(f);
      const s = await copy.startSession(f, sub.id);
      const st = await copy.activatedStudent({ teacherId: f, subjectId: sub.id });
      const r = await copy.checkIn(st.userId, s, (await copy.claim(s)).claim!, st.deviceHash);
      await copy.user(f, (tx) => tx`select public.end_session(${s})`);
      const [ok] = await copy.user(f, (tx) => tx`select * from public.verify_chain()`);
      expect(ok).toMatchObject({ valid: true, checked: "3" });

      await copy.sql`alter table public.ledger_blocks disable trigger ledger_blocks_append_only`;
      await copy.sql`update public.ledger_blocks set payload = jsonb_set(payload, '{present_count}', '5') where block_type = 'session_finalized'`;
      const [bad] = await copy.user(f, (tx) => tx`select * from public.verify_chain()`);
      expect(bad).toMatchObject({
        valid: false,
        first_broken_index: "2",
        reason: "payload_hash does not match payload",
      });

      await copy.sql`alter table public.attendance disable trigger attendance_append_only`;
      await copy.sql`update public.attendance set enrollment_no = 'FORGED001' where id = ${r.attendance_id}`;
      const [rec] = await copy.user(
        f,
        (tx) => tx`select public.verify_record(${r.record_hash}) as v`,
      );
      expect(rec!.v).toMatchObject({
        valid: false,
        checks: { record_hash: false, ledger_payload: false },
      });
    } finally {
      await copy.close();
    }
  });

  it("verify_record does not leak other students' records", async () => {
    const [mine] = await db.user(
      alice.userId,
      (tx) => tx`select public.verify_record(${aliceReceipt.record_hash}) as v`,
    );
    expect(mine!.v.valid).toBe(true);
    const [theirs] = await db.user(
      bob.userId,
      (tx) => tx`select public.verify_record(${aliceReceipt.record_hash}) as v`,
    );
    expect(theirs!.v).toEqual({
      valid: false,
      found: false,
      message: "No record with this hash is visible to you.",
    });
    const [stranger] = await db.user(
      otherFaculty,
      (tx) => tx`select public.verify_record(${aliceReceipt.record_hash}) as v`,
    );
    expect(stranger!.v.found).toBe(false);
  });

  it("ledger explorer hides payloads and signer ids from students and faculty", async () => {
    const rows = await db.user(
      alice.userId,
      (tx) => tx`select * from public.ledger_explorer(null, 10)`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.payload === null && r.signer_user_id === null)).toBe(true);
    const staffRows = await db.user(
      dean2,
      (tx) => tx`select * from public.ledger_explorer(null, 10)`,
    );
    expect(staffRows.some((r) => r.payload !== null)).toBe(true);
    expect(await db.user(alice.userId, (tx) => tx`select * from public.ledger_blocks`)).toEqual([]);
    expect(await db.user(faculty, (tx) => tx`select * from public.ledger_blocks`)).toEqual([]);
  });
});

describe("J. row level security by role", () => {
  it("students see only their own student row, attendance, enrolment and devices", async () => {
    const st = await db.user(alice.userId, (tx) => tx`select name from public.students`);
    expect(st.map((s) => s.name)).toEqual(["Alice Student"]);
    const att = await db.user(alice.userId, (tx) => tx`select student_name from public.attendance`);
    expect(att.map((a) => a.student_name)).toEqual(["Alice Student"]);
    expect(
      await db.user(alice.userId, (tx) => tx`select student_id from public.student_subjects`),
    ).toEqual([{ student_id: alice.studentId }]);
    expect(
      (await db.user(alice.userId, (tx) => tx`select student_id from public.student_devices`)).map(
        (d) => d.student_id,
      ),
    ).toEqual([alice.studentId]);
    expect(await db.user(alice.userId, (tx) => tx`select * from public.device_flags`)).toEqual([]);
    expect(
      await db.user(alice.userId, (tx) => tx`select * from public.session_absentees(${sid})`),
    ).toEqual([]);
  });

  it("nobody can read session secrets, device token hashes or activation code hashes via the API", async () => {
    for (const uid of [alice.userId, faculty, dean2, dean]) {
      await expectPgError(
        db.user(uid, (tx) => tx`select * from private.session_secrets`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`select token_hash from public.student_devices`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`select device_hash from public.attendance`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`select code_hash from public.subject_activation_codes`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`select * from public.student_activation`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`select new_token_hash from public.rebind_requests`),
        /permission denied/,
      );
    }
    const [cols] =
      await db.sql`select string_agg(column_name, ',' order by column_name) as c from information_schema.columns where table_schema = 'public' and table_name = 'sessions'`;
    expect(cols!.c).not.toMatch(/secret|faculty_lat|faculty_lng/);
  });

  it("faculty see only their own subjects, sessions and attendance", async () => {
    expect(await db.user(otherFaculty, (tx) => tx`select id from public.sessions`)).toEqual([]);
    expect(await db.user(otherFaculty, (tx) => tx`select id from public.attendance`)).toEqual([]);
    expect(await db.user(otherFaculty, (tx) => tx`select id from public.students`)).toEqual([]);
    expect(await db.user(otherFaculty, (tx) => tx`select id from public.subjects`)).toEqual([]);
    expect(await db.user(faculty, (tx) => tx`select id from public.attendance`)).toHaveLength(2);
    expect(await db.user(faculty, (tx) => tx`select id from public.students`)).toHaveLength(2);
    // Faculty cannot create subjects for someone else or edit others' subjects.
    await expectPgError(
      db.user(
        otherFaculty,
        (tx) => tx`
      insert into public.subjects (teacher_id, name, code, course, semester) values (${faculty}, 'X', 'X1', 'C', '1')`,
      ),
      /row-level security/,
    );
    const upd = await db.user(
      otherFaculty,
      (tx) => tx`update public.subjects set name = 'Hijacked' where id = ${subjectId} returning id`,
    );
    expect(upd).toEqual([]);
  });

  it("students and deans cannot create subjects", async () => {
    await expectPgError(
      db.user(
        alice.userId,
        (tx) => tx`
      insert into public.subjects (teacher_id, name, code, course, semester) values (${alice.userId}, 'X', 'X2', 'C', '1')`,
      ),
      /row-level security/,
    );
    await expectPgError(
      db.user(
        dean2,
        (tx) => tx`
      insert into public.subjects (teacher_id, name, code, course, semester) values (${dean2}, 'X', 'X3', 'C', '1')`,
      ),
      /row-level security/,
    );
  });

  it("deans have oversight reads", async () => {
    for (const uid of [dean2, dean]) {
      expect(
        await db.user(uid, (tx) => tx`select id from public.attendance where session_id = ${sid}`),
      ).toHaveLength(2);
      expect(
        (await db.user(uid, (tx) => tx`select id from public.students`)).length,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it("anonymous users can read nothing but checkin_info", async () => {
    for (const t of [
      "students",
      "attendance",
      "sessions",
      "subjects",
      "ledger_blocks",
      "student_devices",
      "user_roles",
      "app_settings",
      "effective_attendance",
    ]) {
      await expectPgError(
        db.anon((tx) => tx.unsafe(`select * from public.${t}`)),
        /permission denied/,
      );
    }
    await expectPgError(
      db.anon((tx) => tx`select public.start_session(${subjectId})`),
      /permission denied/,
    );
    await expectPgError(
      db.anon((tx) => tx`select public.verify_chain()`),
      /permission denied/,
    );
  });

  it("students cannot call staff workflows", async () => {
    await expectPgError(
      db.user(alice.userId, (tx) => tx`select public.end_session(${sid})`),
      /faculty owner/,
    );
    await expectPgError(
      db.user(alice.userId, (tx) => tx`select public.import_roster('[]'::jsonb)`),
      /Only the programme coordinator/,
    );
    await expectPgError(
      db.user(
        alice.userId,
        (tx) => tx`select public.create_subject_activation_code(${subjectId}, 1)`,
      ),
      /teacher/,
    );
    const [r] = await db.user(
      alice.userId,
      (tx) => tx`select public.request_staff_access('faculty') as r`,
    );
    expect(r!.r).toMatchObject({ ok: false, code: "student_account" });
  });
});
