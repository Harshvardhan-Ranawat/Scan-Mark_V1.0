/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed JSON results in assertions */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPgError, newDeviceHash, openTestDb, sha, type TestDb } from "./helpers";

let db: TestDb;
let faculty: string;
let dean: string;
let coordinator: string;
let subject: { id: string; code: string };

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  dean = await db.staff("dean");
  coordinator = await db.coordinator("DFIS");
  subject = await db.subject(faculty, {
    code: "FS301",
    course: "Msc DFIS",
    semester: "1",
  });
});
afterAll(async () => {
  await db.close();
});

const finalize = async (
  userId: string,
  enrollment: string,
  code: string,
  device = newDeviceHash(),
  name = "Riya Shah",
) => {
  const [r] = await db.service(
    (tx) => tx`
    select public.activation_finalize(${userId}, ${enrollment}, ${code}, ${name}, 'Msc DFIS', '1', ${device}, ${sha("ua")}) as r`,
  );
  return r!.r as Record<string, any>;
};
const precheck = async (enrollment: string, code: string) => {
  const [r] = await db.service(
    (tx) => tx`select public.activation_precheck(${enrollment}, ${code}) as r`,
  );
  return r!.r as Record<string, any>;
};
const importRoster = async (rows: object[]) => {
  const [r] = await db.user(
    coordinator,
    (tx) => tx`select public.import_roster(${db.sql.json(rows as never)}) as r`,
  );
  return r!.r as Record<string, any>;
};

describe("B. activation with a teacher (subject) code", () => {
  it("saves real full name and normalised enrollment separately, enrols, binds device", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(await precheck(" 0021fs001 ", code)).toMatchObject({
      ok: true,
      kind: "subject",
      enrollment_no: "0021FS001",
    });
    const uid = await db.createAuthUser();
    const device = newDeviceHash();
    const r = await finalize(uid, " 0021fs001 ", code.toLowerCase(), device, "  Riya   Shah ");
    expect(r).toMatchObject({ ok: true, retry: false });
    const [st] =
      await db.sql`select enrollment_no, name, course, semester, user_id from public.students where id = ${r.student_id}`;
    expect(st).toEqual({
      enrollment_no: "0021FS001",
      name: "Riya Shah",
      course: "Msc DFIS",
      semester: "1",
      user_id: uid,
    });
    expect(
      await db.count(
        "public.student_subjects",
        `student_id = '${r.student_id}' and subject_id = '${subject.id}'`,
      ),
    ).toBe(1);
    expect(await db.count("public.user_roles", `user_id = '${uid}' and role = 'student'`)).toBe(1);
    expect(
      await db.count(
        "public.student_devices",
        `student_id = '${r.student_id}' and active and token_hash = '${device}'`,
      ),
    ).toBe(1);
    // Retrying the same finalisation is idempotent.
    expect(await finalize(uid, "0021FS001", code, device)).toMatchObject({ ok: true, retry: true });
  });

  it("a teacher code is reusable by different students until it expires or is revoked", async () => {
    const { id, code } = await db.subjectCode(faculty, subject.id, 1);
    expect(await finalize(await db.createAuthUser(), "0021FS101", code)).toMatchObject({
      ok: true,
    });
    expect(await finalize(await db.createAuthUser(), "0021FS102", code)).toMatchObject({
      ok: true,
    });

    await db.setClockOffset(3601);
    expect(await precheck("0021FS103", code)).toMatchObject({ ok: false, code: "code_expired" });
    await db.setClockOffset(0);

    await db.user(faculty, (tx) => tx`select public.revoke_subject_activation_code(${id})`);
    expect(await precheck("0021FS104", code)).toMatchObject({ ok: false, code: "code_revoked" });
  });

  it("rejects an already activated enrollment, but only reveals that to a valid code holder", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    await finalize(await db.createAuthUser(), "0021FS200", code);
    expect(await precheck("0021FS200", code)).toMatchObject({
      ok: false,
      code: "already_activated",
    });
    expect(await finalize(await db.createAuthUser(), "0021FS200", code)).toMatchObject({
      ok: false,
      code: "already_activated",
    });
    expect(await precheck("0021FS200", "WRONG-CODE")).toMatchObject({
      ok: false,
      code: "invalid_code",
    });
  });

  it("never links a staff login or an already linked account as a student", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    const staff = await db.staff("faculty");
    expect(await finalize(staff, "0021FS300", code)).toMatchObject({
      ok: false,
      code: "account_in_use",
    });
    const uid = await db.createAuthUser();
    await finalize(uid, "0021FS301", code);
    expect(await finalize(uid, "0021FS302", code)).toMatchObject({
      ok: false,
      code: "account_in_use",
    });
  });

  it("refuses a browser already approved for another student and flags the owner", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    const device = newDeviceHash();
    const first = await finalize(await db.createAuthUser(), "0021FS400", code, device);
    const r = await finalize(await db.createAuthUser(), "0021FS401", code, device);
    expect(r).toMatchObject({ ok: false, code: "device_in_use" });
    expect(
      await db.count(
        "public.device_flags",
        `student_id = '${first.student_id}' and kind = 'shared_device'`,
      ),
    ).toBe(1);
    expect(await db.count("public.students", `enrollment_no = '0021FS401'`)).toBe(0);
  });

  it("validates enrollment format and name", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    expect(await precheck("A", code)).toMatchObject({ ok: false, code: "invalid_enrollment" });
    expect(
      await finalize(await db.createAuthUser(), "0021FS500", code, newDeviceHash(), "R"),
    ).toMatchObject({ ok: false, code: "invalid_name" });
  });

  it("orphan check identifies Auth users safe to delete after a failed activation", async () => {
    const uid = await db.createAuthUser();
    const [a] = await db.service((tx) => tx`select public.activation_orphan(${uid}) as o`);
    expect(a!.o).toBe(true);
    const { code } = await db.subjectCode(faculty, subject.id);
    await finalize(uid, "0021FS600", code);
    const [b] = await db.service((tx) => tx`select public.activation_orphan(${uid}) as o`);
    expect(b!.o).toBe(false);
  });
});

describe("anti-proxy activation policy", () => {
  it("by default class codes cannot create accounts; only a dean can allow it", async () => {
    await db.sql`update public.app_settings set allow_class_code_activation = false`;
    try {
      const { code } = await db.subjectCode(faculty, subject.id);
      expect(await precheck("0021FS777", code)).toMatchObject({
        ok: false,
        code: "class_code_not_allowed",
      });
      expect(await finalize(await db.createAuthUser(), "0021FS777", code)).toMatchObject({
        ok: false,
        code: "class_code_not_allowed",
      });
      expect(await db.count("public.students", "enrollment_no = '0021FS777'")).toBe(0);
      // An activated student can still join a subject with a class code.
      await db.sql`update public.app_settings set allow_class_code_activation = true`;
      const other = await db.subject(faculty);
      const st = await db.activatedStudent({ teacherId: faculty, subjectId: other.id });
      await db.sql`update public.app_settings set allow_class_code_activation = false`;
      const [j] = await db.user(
        st.userId,
        (tx) => tx`select public.join_subject_with_code(${code}) as r`,
      );
      expect(j!.r).toMatchObject({ ok: true, subject_id: subject.id });
      // Only a dean changes the policy.
      await expectPgError(
        db.user(faculty, (tx) => tx`select public.set_class_code_activation(true)`),
        /Only a dean/,
      );
      await db.user(dean, (tx) => tx`select public.set_class_code_activation(true)`);
      const [cfg] = await db.sql`select allow_class_code_activation as a from public.app_settings`;
      expect(cfg!.a).toBe(true);
    } finally {
      await db.sql`update public.app_settings set allow_class_code_activation = true`;
    }
  });

  it("a fresh install defaults to personal codes only", async () => {
    const [d] =
      await db.sql`select column_default from information_schema.columns where table_name = 'app_settings' and column_name = 'allow_class_code_activation'`;
    expect(d!.column_default).toBe("false");
  });
});

describe("B. roster (single-use) codes and roster import", () => {
  it("imports, returns plain codes once, stores only hashes, and appends roster_enrolled", async () => {
    const before = await db.count("public.ledger_blocks", "block_type = 'roster_enrolled'");
    const r = await importRoster([
      {
        enrollment_no: "007700",
        name: "Kabir Mehta",
        course: "Msc DFIS",
        semester: "1",
        subject_codes: "fs301",
      },
      {
        enrollment_no: "007701",
        name: "Nisha Rao",
        course: "Msc DFIS",
        semester: "1",
        subject_codes: "FS301",
      },
    ]);
    expect(r).toMatchObject({ ok: true, rows: 2, students_created: 2, enrolments_added: 2 });
    expect(r.codes).toHaveLength(2);
    const code = r.codes.find((c: any) => c.enrollment_no === "007700").code as string;
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    const stored = await db.sql`select code_hash from public.student_activation`;
    expect(stored.every((s) => /^[0-9a-f]{64}$/.test(s.code_hash) && s.code_hash !== code)).toBe(
      true,
    );
    expect(await db.count("public.ledger_blocks", "block_type = 'roster_enrolled'")).toBe(
      before + 1,
    );
    // Leading zeros preserved.
    expect(await db.count("public.students", "enrollment_no = '007700'")).toBe(1);

    // Roster details win over student-typed values; the code is single use.
    const uid = await db.createAuthUser();
    expect(await finalize(uid, "007700", code, newDeviceHash(), "Someone Else")).toMatchObject({
      ok: true,
    });
    const [st] = await db.sql`select name from public.students where enrollment_no = '007700'`;
    expect(st!.name).toBe("Kabir Mehta");
    expect(await precheck("007700", code)).toMatchObject({ ok: false, code: "code_used" });

    // The code is bound to its enrollment.
    const nishaCode = r.codes.find((c: any) => c.enrollment_no === "007701").code as string;
    expect(await precheck("007700", nishaCode)).toMatchObject({ ok: false, code: "invalid_code" });
    // A shared teacher code cannot claim a roster entry that has a personal code.
    const { code: teacherCode } = await db.subjectCode(faculty, subject.id);
    expect(await precheck("007701", teacherCode)).toMatchObject({
      ok: false,
      code: "roster_code_required",
    });

    // Re-import replaces the unused code; the old one becomes "revoked".
    const again = await importRoster([
      {
        enrollment_no: "007701",
        name: "Nisha Rao",
        course: "Msc DFIS",
        semester: "1",
        subject_codes: "FS301",
      },
    ]);
    expect(await precheck("007701", nishaCode)).toMatchObject({ ok: false, code: "code_revoked" });
    expect(await precheck("007701", again.codes[0].code)).toMatchObject({
      ok: true,
      kind: "roster",
    });
  });

  it("expired roster codes are rejected", async () => {
    const r = await importRoster([
      {
        enrollment_no: "007800",
        name: "Om Joshi",
        course: "Msc DFIS",
        semester: "1",
        subject_codes: "FS301",
      },
    ]);
    await db.setClockOffset(31 * 86400);
    expect(await precheck("007800", r.codes[0].code)).toMatchObject({
      ok: false,
      code: "code_expired",
    });
    await db.setClockOffset(0);
  });

  it("validates every row and writes nothing when any row is invalid", async () => {
    const students = await db.count("public.students");
    const r = await importRoster([
      {
        enrollment_no: "008000",
        name: "Valid Person",
        course: "Msc DFIS",
        semester: "1",
        subject_codes: "FS301",
      },
      {
        enrollment_no: "008000",
        name: "Dup Person",
        course: "Msc DFIS",
        semester: "1",
        subject_codes: "",
      },
      { enrollment_no: "!", name: "Bad", course: "x", semester: "1", subject_codes: "" },
      {
        enrollment_no: "008001",
        name: "Wrong Scope",
        course: "B.Tech",
        semester: "1",
        subject_codes: "FS301",
      },
    ]);
    expect(r).toMatchObject({ ok: false, code: "invalid_rows" });
    expect(r.errors.map((e: any) => e.row)).toEqual([2, 3, 4]);
    expect(await db.count("public.students")).toBe(students);
  });

  it("only the programme coordinator registers students, and only into their programme", async () => {
    const row = (enr: string, course: string) => ({
      enrollment_no: enr,
      name: "Scope Test",
      course,
      semester: "1",
      subject_codes: "FS301",
    });
    for (const uid of [faculty, dean]) {
      await expectPgError(
        db.user(
          uid,
          (tx) =>
            tx`select public.import_roster(${db.sql.json([row("009001", "Msc DFIS")] as never)})`,
        ),
        /Only the programme coordinator can register students/,
      );
    }
    const cs = await db.coordinator("CS");
    const [wrong] = await db.user(
      cs,
      (tx) =>
        tx`select public.import_roster(${db.sql.json([row("009002", "Msc DFIS")] as never)}) as r`,
    );
    expect(wrong!.r).toMatchObject({ ok: false, code: "invalid_rows" });
    expect(wrong!.r.errors[0].message).toMatch(/Course must be Msc CS/);
    // Blank course defaults to the coordinator's programme; any faculty's subject in it may be used.
    const ok = await importRoster([row("009003", "")]);
    expect(ok).toMatchObject({ ok: true, rows: 1 });
    const [st] = await db.sql`select course from public.students where enrollment_no = '009003'`;
    expect(st!.course).toBe("Msc DFIS");
    const [blk] =
      await db.sql`select signer_role from public.ledger_blocks where block_type = 'roster_enrolled' order by block_index desc limit 1`;
    expect(blk!.signer_role).toBe("coordinator");
  });

  it("students cannot add students", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    const st = await finalize(await db.createAuthUser(), "0021FS880", code);
    const [u] = await db.sql`select user_id from public.students where id = ${st.student_id}`;
    await expectPgError(
      db.user(u!.user_id, (tx) => tx`select public.import_roster('[{}]'::jsonb)`),
      /Only the programme coordinator/,
    );
  });
});

describe("student password reset codes", () => {
  it("are single use, bound to the enrollment, and issued by the student's faculty or the dean", async () => {
    const { code } = await db.subjectCode(faculty, subject.id);
    const uid = await db.createAuthUser();
    const r = await finalize(uid, "0021FS900", code);
    const stranger = await db.staff("faculty");
    await expectPgError(
      db.user(stranger, (tx) => tx`select public.issue_student_reset_code(${r.student_id})`),
      /Only the student's faculty, programme coordinator or the dean/,
    );
    const [byDean] = await db.user(
      dean,
      (tx) => tx`select public.issue_student_reset_code(${r.student_id}) as r`,
    );
    expect(byDean!.r.code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    const [issued] = await db.user(
      faculty,
      (tx) => tx`select public.issue_student_reset_code(${r.student_id}) as r`,
    );
    const resetCode = issued!.r.code as string;
    const [bad] = await db.service(
      (tx) => tx`select public.consume_student_reset_code('0021FS901', ${resetCode}) as r`,
    );
    expect(bad!.r).toMatchObject({ ok: false });
    const [good] = await db.service(
      (tx) => tx`select public.consume_student_reset_code('0021fs900', ${resetCode}) as r`,
    );
    expect(good!.r).toEqual({ ok: true, user_id: uid });
    const [reuse] = await db.service(
      (tx) => tx`select public.consume_student_reset_code('0021FS900', ${resetCode}) as r`,
    );
    expect(reuse!.r).toMatchObject({ ok: false });
  });
});
