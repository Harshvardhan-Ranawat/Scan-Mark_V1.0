import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  blockHash,
  canonicalJson,
  canonicalTs,
  payloadHash,
  recordHash,
  verifyBlocks,
  type LedgerBlock,
} from "@/lib/ledger-verify";
import { openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

describe("browser verifier matches PostgreSQL hashing byte for byte", () => {
  it("canonical JSON and timestamps", async () => {
    const payload = { z: 1, a: 'x"y\\\n\u0001é', m: [true, null, { b: 2, a: -3 }], k: "" };
    const [r] =
      await db.sql`select private.canonical_json(${db.sql.json(payload)}::jsonb) as c, private.canonical_ts('2026-10-21 10:05:12.000123+05:30'::timestamptz) as t`;
    expect(canonicalJson(payload)).toBe(r!.c);
    expect(canonicalTs("2026-10-21 10:05:12.000123+05:30")).toBe(r!.t);
    expect(canonicalTs("2026-10-21T04:35:12.5+00:00")).toBe("2026-10-21T04:35:12.500000Z");
  });

  it("real blocks and attendance records verify in JS, and a tampered copy fails", async () => {
    const f = await db.staff("faculty");
    const sub = await db.subject(f);
    const sid = await db.startSession(f, sub.id);
    const st = await db.activatedStudent({ teacherId: f, subjectId: sub.id });
    const rec = await db.checkIn(st.userId, sid, (await db.claim(sid)).claim!, st.deviceHash);
    await db.user(f, (tx) => tx`select public.end_session(${sid})`);
    const dean = await db.staff("dean");
    // Fetch exactly as PostgREST would serialise (JSON), via the explorer.
    const rows = await db.user(
      dean,
      (tx) => tx`select to_jsonb(e) as j from public.ledger_explorer(null, 50) e`,
    );
    const blocks = rows.map((r) => r.j as LedgerBlock).reverse();
    expect(await verifyBlocks(blocks)).toMatchObject({ valid: true, checked: blocks.length });
    for (const b of blocks) {
      expect(await payloadHash(b.payload!)).toBe(b.payload_hash);
      expect(
        await blockHash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash),
      ).toBe(b.block_hash);
    }
    const [a] =
      await db.sql`select to_jsonb(a) as j from public.attendance a where id = ${rec.attendance_id}`;
    const att = a!.j as {
      block_no: number;
      prev_hash: string;
      session_id: string;
      enrollment_no: string;
      marked_at: string;
      record_hash: string;
    };
    expect(
      await recordHash(
        att.block_no,
        att.prev_hash,
        att.session_id,
        att.enrollment_no,
        att.marked_at,
      ),
    ).toBe(att.record_hash);

    const tampered = structuredClone(blocks);
    (tampered[1]!.payload as Record<string, unknown>)["record_hash"] = "0".repeat(64);
    expect(await verifyBlocks(tampered)).toMatchObject({
      valid: false,
      firstBrokenIndex: tampered[1]!.block_index,
    });
  });
});
