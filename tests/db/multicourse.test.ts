import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPgError, newDeviceHash, openTestDb, sha, type TestDb } from "./helpers";

let db: TestDb;
let faculty: string;
let coordDfis: string;
let coordCs: string;

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  coordDfis = await db.coordinator("DFIS");
  coordCs = await db.coordinator("CS");
});

afterAll(async () => {
  await db.close();
});

describe("multi-course shared subjects & single-QR sessions", () => {
  it("creates one subject across multiple courses, blocks overlapping codes, and allows non-overlapping courses", async () => {
    const [sub] = await db.user(
      faculty,
      (tx) => tx`
        insert into public.subjects (teacher_id, name, code, course, courses, semester)
        values (${faculty}, 'Blockchain & Cryptocurrency', 'bc301', '', ${["Msc DFIS", "Msc CS"]}, '3')
        returning id, code, course, courses`,
    );
    expect(sub).toMatchObject({
      code: "BC301",
      course: "Msc DFIS, Msc CS",
      courses: ["Msc DFIS", "Msc CS"],
    });

    await expectPgError(
      db.user(
        faculty,
        (tx) => tx`
          insert into public.subjects (teacher_id, name, code, course, courses, semester)
          values (${faculty}, 'Other', 'BC301', '', ${["Msc DFIS", "M.Tech AIDS"]}, '3')`,
      ),
      /already exists/,
    );

    const [aids] = await db.user(
      faculty,
      (tx) => tx`
        insert into public.subjects (teacher_id, name, code, course, courses, semester)
        values (${faculty}, 'Blockchain AI', 'BC301', '', ${["M.Tech AIDS"]}, '3')
        returning id, course, courses`,
    );
    expect(aids).toMatchObject({ course: "M.Tech AIDS", courses: ["M.Tech AIDS"] });
  });

  it("lets both programme coordinators read & enrol into the shared subject and checks students in via one QR session", async () => {
    const [sub] = await db.user(
      faculty,
      (tx) => tx`
        insert into public.subjects (teacher_id, name, code, course, courses, semester)
        values (${faculty}, 'Forensic Crypto', 'FC302', '', ${["Msc DFIS", "Msc CS"]}, '3')
        returning id`,
    );

    // Both coordinators see the shared subject via RLS.
    const dfisSeen = await db.user(
      coordDfis,
      (tx) => tx`select id from public.subjects where id = ${sub!.id}`,
    );
    const csSeen = await db.user(
      coordCs,
      (tx) => tx`select id from public.subjects where id = ${sub!.id}`,
    );
    expect(dfisSeen).toHaveLength(1);
    expect(csSeen).toHaveLength(1);

    // Each coordinator imports students of their own programme into the shared subject.
    const [impDfis] = await db.user(
      coordDfis,
      (tx) => tx`
        select public.import_roster(${tx.json([
          {
            enrollment_no: "250447003002",
            name: "Kuldeep Patel",
            course: "Msc DFIS",
            semester: "3",
            subject_codes: "FC302",
          },
          {
            enrollment_no: "250447003027",
            name: "Meet Dharnidhar",
            course: "Msc DFIS",
            semester: "3",
            subject_codes: "FC302",
          },
        ])}::jsonb) as r`,
    );
    const [impCs] = await db.user(
      coordCs,
      (tx) => tx`
        select public.import_roster(${tx.json([
          {
            enrollment_no: "250447002004",
            name: "Hitarth Gohel",
            course: "Msc CS",
            semester: "3",
            subject_codes: "FC302",
          },
        ])}::jsonb) as r`,
    );
    const dfisCodes = (
      impDfis!.r as { ok: boolean; codes: { enrollment_no: string; code: string }[] }
    ).codes;
    const csCodes = (impCs!.r as { ok: boolean; codes: { enrollment_no: string; code: string }[] })
      .codes;
    expect(dfisCodes).toHaveLength(2);
    expect(csCodes).toHaveLength(1);

    // Activate one DFIS student and one CS student (leave the 2nd DFIS student absent).
    const uDfis = await db.createAuthUser({ email: "dfis@students.scanmark.invalid" });
    const dDfis = newDeviceHash();
    await db.service(
      (tx) => tx`
        select public.activation_finalize(${uDfis}, '250447003002', ${dfisCodes[0]!.code}, 'Kuldeep Patel', 'Msc DFIS', '3', ${dDfis}, ${sha("ua")})`,
    );
    const uCs = await db.createAuthUser({ email: "cs@students.scanmark.invalid" });
    const dCs = newDeviceHash();
    await db.service(
      (tx) => tx`
        select public.activation_finalize(${uCs}, '250447002004', ${csCodes[0]!.code}, 'Hitarth Gohel', 'Msc CS', '3', ${dCs}, ${sha("ua")})`,
    );

    // One shared session -> one QR -> both students scan and mark attendance with coordinates.
    const sid = await db.startSession(faculty, sub!.id);
    const qr = await db.qrToken(sid);
    const c1 = await db.claim(sid, qr);
    const c2 = await db.claim(sid, qr);
    expect(c1.ok && c2.ok).toBe(true);

    const r1 = await db.checkIn(uDfis, sid, c1.claim!, dDfis, 23.023, 72.5714);
    const r2 = await db.checkIn(uCs, sid, c2.claim!, dCs, 23.0231, 72.5715);
    expect(r1.ok && r2.ok).toBe(true);

    const present = await db.user(
      faculty,
      (tx) => tx`select enrollment_no, student_course from public.session_present(${sid})`,
    );
    expect(present).toEqual(
      expect.arrayContaining([
        { enrollment_no: "250447003002", student_course: "Msc DFIS" },
        { enrollment_no: "250447002004", student_course: "Msc CS" },
      ]),
    );

    const absentees = await db.user(
      faculty,
      (tx) => tx`select enrollment_no, course from public.session_absentees(${sid})`,
    );
    expect(absentees).toEqual([{ enrollment_no: "250447003027", course: "Msc DFIS" }]);

    const exported = await db.user(
      faculty,
      (tx) =>
        tx`select enrollment_no, student_course, gps_lat::text, gps_lng::text from public.session_export(${sid})`,
    );
    expect(exported).toHaveLength(2);
    expect(exported.filter((e) => e.student_course === "Msc DFIS")).toHaveLength(1);
    expect(exported.filter((e) => e.student_course === "Msc CS")).toHaveLength(1);
    expect(exported[0]!.gps_lat).toBe("23.0230");
  });
});
