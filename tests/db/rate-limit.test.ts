import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

const hit = async (bucket: string, max = 10) => {
  const [r] = await db.service(
    (tx) => tx`select public.rate_limit_hit(${bucket}, ${max}, 60) as ok`,
  );
  return r!.ok as boolean;
};

describe("N. shared rate limit", () => {
  it("allows exactly the configured number per window, then rejects", async () => {
    await db.alignToWindow(0);
    const results = [];
    for (let i = 0; i < 11; i++) results.push(await hit("checkin:user-1"));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(results[10]).toBe(false);
    expect(await hit("checkin:user-2")).toBe(true);
  });

  it("starts a fresh window after the window elapses", async () => {
    const offset = await db.alignToWindow(0, 30);
    for (let i = 0; i < 10; i++) await hit("checkin:user-3");
    expect(await hit("checkin:user-3")).toBe(false);
    await db.setClockOffset(offset + 61);
    expect(await hit("checkin:user-3")).toBe(true);
  });

  it("parallel hits are counted exactly (shared state, not per-process)", async () => {
    await db.alignToWindow(0, 60);
    const results = await Promise.all(Array.from({ length: 25 }, () => hit("checkin:parallel")));
    expect(results.filter(Boolean)).toHaveLength(10);
  });

  it("is not callable by browsers", async () => {
    const u = await db.createAuthUser();
    await expect(db.user(u, (tx) => tx`select public.rate_limit_hit('x', 10, 60)`)).rejects.toThrow(
      /permission denied/,
    );
  });
});
