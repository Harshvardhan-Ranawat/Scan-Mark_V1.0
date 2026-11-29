import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

const dist = async (a: [number, number], b: [number, number]) => {
  const [r] = await db.sql`select private.distance_m(${a[0]}, ${a[1]}, ${b[0]}, ${b[1]}) as d`;
  return Number(r!.d);
};

describe("Haversine distance (metres)", () => {
  it("matches known distances north-south, east-west and long range", async () => {
    // 0.0001 deg latitude ~ 11.1 m
    expect(await dist([23.2156, 72.6369], [23.2157, 72.6369])).toBeCloseTo(11.12, 1);
    // 0.0001 deg longitude at 23.2 deg N ~ 11.1 * cos(23.2) ~ 10.22 m
    expect(await dist([23.2156, 72.6369], [23.2156, 72.637])).toBeCloseTo(10.22, 1);
    // Gandhinagar -> Mumbai: 4.14 deg of latitude ~ 460 km great-circle
    const gm = await dist([23.2156, 72.6369], [19.076, 72.8777]);
    expect(gm).toBeGreaterThan(455_000);
    expect(gm).toBeLessThan(465_000);
    // Symmetric and zero for the same point
    expect(await dist([19.076, 72.8777], [23.2156, 72.6369])).toBeCloseTo(gm, 3);
    expect(await dist([23.2156, 72.6369], [23.2156, 72.6369])).toBe(0);
  });
});

describe("class centre must be a precise fix", () => {
  it("refuses an imprecise (IP-based) centre and lets the owner re-capture it", async () => {
    const faculty = await db.staff("faculty");
    const dean = await db.staff("dean");
    await db.user(
      dean,
      (tx) => tx`select public.update_settings(true, 30, 'Asia/Kolkata', 60, 10, '{}')`,
    );
    const sub = await db.subject(faculty);
    await expect(db.startSession(faculty, sub.id, 60, 19.076, 72.8777, 5000)).rejects.toThrow(
      /too imprecise \(accuracy ±5000 m\)/,
    );
    await expect(db.startSession(faculty, sub.id, 60, 19.076, 72.8777, null)).rejects.toThrow(
      /too imprecise/,
    );
    const sid = await db.startSession(faculty, sub.id, 60, 19.076, 72.8777, 40);

    const student = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    const far = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
      23.2156,
      72.6369,
    );
    expect(far).toMatchObject({ ok: false, code: "out_of_range" });

    const other = await db.staff("faculty");
    await expect(
      db.user(
        other,
        (tx) => tx`select public.update_session_location(${sid}, 23.2156, 72.6369, 8)`,
      ),
    ).rejects.toThrow(/Only the faculty owner/);
    await expect(
      db.user(
        faculty,
        (tx) => tx`select public.update_session_location(${sid}, 23.2156, 72.6369, 900)`,
      ),
    ).rejects.toThrow(/too imprecise/);
    const [r] = await db.user(
      faculty,
      (tx) => tx`select public.update_session_location(${sid}, 23.2156, 72.6369, 8) as r`,
    );
    expect(r!.r).toEqual({ ok: true, accuracy_m: 8 });
    const near = await db.checkIn(
      student.userId,
      sid,
      (await db.claim(sid)).claim!,
      student.deviceHash,
      23.2157,
      72.6369,
    );
    expect(near).toMatchObject({ ok: true });

    await db.user(faculty, (tx) => tx`select public.end_session(${sid})`);
    await expect(
      db.user(
        faculty,
        (tx) => tx`select public.update_session_location(${sid}, 23.2156, 72.6369, 8)`,
      ),
    ).rejects.toThrow(/closed/);
    await db.user(
      dean,
      (tx) => tx`select public.update_settings(false, 100, 'Asia/Kolkata', 60, 10, '{}')`,
    );
  });
});
