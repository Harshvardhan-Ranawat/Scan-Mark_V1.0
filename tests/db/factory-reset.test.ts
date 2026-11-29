import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPgError, openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

describe("supabase/updates/factory-reset-test-data.sql", () => {
  it("empties all app data, re-seeds genesis, keeps settings and restores the append-only guards", async () => {
    const f = await db.staff("faculty");
    const sub = await db.subject(f);
    const sid = await db.startSession(f, sub.id);
    const st = await db.activatedStudent({ teacherId: f, subjectId: sub.id });
    await db.checkIn(st.userId, sid, (await db.claim(sid)).claim!, st.deviceHash);
    await db.user(f, (tx) => tx`select public.end_session(${sid})`);
    await db.sql`update public.app_settings set gps_default_radius_m = 3.5`;

    // The script has its own begin/commit, so it needs a dedicated connection.
    const conn = await db.sql.reserve();
    try {
      await conn.unsafe(
        readFileSync(join(process.cwd(), "supabase/updates/factory-reset-test-data.sql"), "utf8"),
      );
    } finally {
      conn.release();
    }

    for (const t of [
      "students",
      "attendance",
      "sessions",
      "subjects",
      "user_roles",
      "session_roster",
      "student_devices",
    ]) {
      expect(await db.count(`public.${t}`), t).toBe(0);
    }
    const blocks = await db.sql`select block_index, block_type from public.ledger_blocks`;
    expect(blocks).toEqual([{ block_index: "0", block_type: "genesis" }]);
    const [chain] = await db.sql`select * from public.verify_chain()`;
    expect(chain!.valid).toBe(true);
    const [cfg] = await db.sql`select gps_default_radius_m::text as r from public.app_settings`;
    expect(cfg!.r).toBe("3.5");
    await expectPgError(db.sql`delete from public.ledger_blocks`, /append-only/);
    await expectPgError(db.sql`truncate public.attendance`, /append-only/);

    // The app works again from scratch.
    const f2 = await db.staff("faculty");
    const sub2 = await db.subject(f2);
    const sid2 = await db.startSession(f2, sub2.id);
    const st2 = await db.activatedStudent({ teacherId: f2, subjectId: sub2.id });
    const r = await db.checkIn(st2.userId, sid2, (await db.claim(sid2)).claim!, st2.deviceHash);
    expect(r).toMatchObject({ ok: true, block_no: 1, ledger_index: 1 });
  });
});
