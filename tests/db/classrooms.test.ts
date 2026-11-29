import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPgError, openTestDb, type TestDb } from "./helpers";

let db: TestDb;
let faculty: string;
let coordinator: string;
let dean: string;

beforeAll(async () => {
  db = await openTestDb();
  faculty = await db.staff("faculty");
  coordinator = await db.coordinator("DFIS");
  dean = await db.staff("dean");
  await db.user(
    dean,
    (tx) => tx`select public.update_settings(true, 15, 'Asia/Kolkata', 60, 10, '{}')`,
  );
});
afterAll(async () => {
  await db.close();
});

const save = (
  uid: string,
  name: string,
  lat: number,
  lng: number,
  acc: number | null,
  source: string,
  id: string | null = null,
) =>
  db.user(
    uid,
    (tx) =>
      tx`select * from public.save_classroom(${id}, ${name}, ${lat}, ${lng}, ${acc}, ${source})`,
  );

describe("saved classrooms", () => {
  it("only coordinators and the dean manage rooms; staff can read them, students cannot", async () => {
    const [room] = await save(coordinator, " Lab  3 ", 23.2156, 72.6369, 8, "device");
    expect(room).toMatchObject({ name: "Lab 3", source: "device", accuracy_m: "8.0" });
    await save(dean, "Seminar Hall", 23.216, 72.6372, null, "manual");
    await expectPgError(
      save(faculty, "Room X", 23.2, 72.6, 5, "device"),
      /Only a programme coordinator or the dean/,
    );
    expect(
      (await db.user(faculty, (tx) => tx`select name from public.classrooms order by name`)).map(
        (r) => r.name,
      ),
    ).toEqual(["Lab 3", "Seminar Hall"]);
    const sub = await db.subject(faculty);
    const st = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    expect(await db.user(st.userId, (tx) => tx`select * from public.classrooms`)).toEqual([]);
    await expectPgError(
      db.user(
        faculty,
        (tx) =>
          tx`insert into public.classrooms (name, lat, lng, source) values ('x', 1, 1, 'manual')`,
      ),
      /permission denied/,
    );
  });

  it("a device capture must be precise; duplicate names are refused", async () => {
    await expectPgError(
      save(coordinator, "Room IP", 19.07, 72.87, 4000, "device"),
      /too imprecise \(accuracy ±4000 m\)/,
    );
    await expectPgError(save(coordinator, "lab 3", 23.2, 72.6, null, "manual"), /already exists/);
  });

  it("a session started from a laptop with a saved room uses the room as the centre", async () => {
    const [room] = await db.sql`select id from public.classrooms where name = 'Lab 3'`;
    const sub = await db.subject(faculty);
    // No device coordinates at all (laptop), just the room.
    const [s] = await db.user(
      faculty,
      (tx) => tx`select public.start_session(${sub.id}, 60, null, null, null, ${room!.id}) as id`,
    );
    const sid = s!.id as string;
    const [sess] =
      await db.sql`select classroom_id, gps_required from public.sessions where id = ${sid}`;
    expect(sess).toEqual({ classroom_id: room!.id, gps_required: true });
    const st = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    // ~11 m north of the room: inside 15 m.
    expect(
      await db.checkIn(
        st.userId,
        sid,
        (await db.claim(sid)).claim!,
        st.deviceHash,
        23.2157,
        72.6369,
      ),
    ).toMatchObject({ ok: true });
    const st2 = await db.activatedStudent({ teacherId: faculty, subjectId: sub.id });
    // ~44 m away: outside.
    expect(
      await db.checkIn(
        st2.userId,
        sid,
        (await db.claim(sid)).claim!,
        st2.deviceHash,
        23.216,
        72.6369,
      ),
    ).toMatchObject({ code: "out_of_range" });
  });

  it("removed rooms cannot be used, and a laptop without a room cannot start", async () => {
    const [room] = await db.sql`select id from public.classrooms where name = 'Seminar Hall'`;
    await db.user(dean, (tx) => tx`select public.archive_classroom(${room!.id})`);
    const sub = await db.subject(faculty);
    await expectPgError(
      db.user(
        faculty,
        (tx) => tx`select public.start_session(${sub.id}, 60, null, null, null, ${room!.id})`,
      ),
      /not available/,
    );
    await expectPgError(
      db.user(
        faculty,
        (tx) => tx`select public.start_session(${sub.id}, 60, 19.07, 72.87, 4000, null)`,
      ),
      /too imprecise/,
    );
    // Archived names can be reused.
    await save(dean, "Seminar Hall", 23.2161, 72.6373, null, "manual");
  });

  it("the classroom on a session cannot be changed afterwards", async () => {
    const [room] = await db.sql`select id from public.classrooms where name = 'Lab 3'`;
    const sub = await db.subject(faculty);
    const [s] = await db.user(
      faculty,
      (tx) => tx`select public.start_session(${sub.id}, 60, null, null, null, ${room!.id}) as id`,
    );
    await expectPgError(
      db.sql`update public.sessions set classroom_id = null where id = ${s!.id}`,
      /only through the attendance workflow/,
    );
  });
});
