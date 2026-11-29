import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

describe("bootstrap", () => {
  it("seeds exactly one genesis block and a valid chain", async () => {
    const blocks =
      await db.sql`select block_index, block_type, previous_hash from public.ledger_blocks`;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      block_index: "0",
      block_type: "genesis",
      previous_hash: "0".repeat(64),
    });
    const [v] = await db.user(
      await db.staff("faculty"),
      (tx) => tx`select * from public.verify_chain()`,
    );
    expect(v).toMatchObject({ valid: true, checked: "1" });
  });

  it("settings default GPS off, 100 m, Asia/Kolkata", async () => {
    const [s] =
      await db.sql`select gps_enabled, gps_default_radius_m::float8 as gps_default_radius_m, institution_timezone from public.app_settings`;
    expect(s).toEqual({
      gps_enabled: false,
      gps_default_radius_m: 100,
      institution_timezone: "Asia/Kolkata",
    });
  });
});
