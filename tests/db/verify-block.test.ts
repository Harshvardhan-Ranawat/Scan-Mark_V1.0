/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed JSON results in assertions */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

const verify = async (uid: string, hash: string) =>
  (await db.user(uid, (tx) => tx`select public.verify_block(${hash}) as v`))[0]!.v as Record<
    string,
    any
  >;

describe("verify_block", () => {
  it("verifies check-in and session blocks, links both ways, and respects visibility", async () => {
    const f = await db.staff("faculty");
    const sub = await db.subject(f);
    const sid = await db.startSession(f, sub.id);
    const alice = await db.activatedStudent({ teacherId: f, subjectId: sub.id });
    const bob = await db.activatedStudent({ teacherId: f, subjectId: sub.id });
    const r = await db.checkIn(alice.userId, sid, (await db.claim(sid)).claim!, alice.deviceHash);
    await db.user(f, (tx) => tx`select public.end_session(${sid})`);

    const v = await verify(f, r.block_hash.toUpperCase());
    expect(v).toMatchObject({
      valid: true,
      found: true,
      checks: {
        payload_hash: true,
        block_hash: true,
        prev_link: true,
        next_link: true,
        attendance_record: true,
      },
      block: {
        block_index: r.ledger_index,
        block_type: "checkin",
        signer_role: "student",
        is_latest: false,
      },
      record_hash: r.record_hash,
    });
    expect(v).not.toHaveProperty("payload");

    const [fin] =
      await db.sql`select block_hash from public.ledger_blocks where block_type = 'session_finalized' order by block_index desc limit 1`;
    const vf = await verify(f, fin!.block_hash);
    expect(vf).toMatchObject({
      valid: true,
      block: { block_type: "session_finalized", is_latest: true },
      record_hash: null,
    });
    expect(vf.checks).not.toHaveProperty("attendance_record");

    // Everyone can verify any block; only the owner/staff get the anchored record hash.
    expect(await verify(alice.userId, r.block_hash)).toMatchObject({
      valid: true,
      found: true,
      record_hash: r.record_hash,
    });
    const forBob = await verify(bob.userId, r.block_hash);
    expect(forBob).toMatchObject({
      valid: true,
      found: true,
      record_hash: null,
      block: { block_type: "checkin" },
    });
    expect(JSON.stringify(forBob)).not.toContain(alice.enrollment);
    expect(await verify(bob.userId, fin!.block_hash)).toMatchObject({ valid: true, found: true });
    expect(await verify(f, "0".repeat(64))).toMatchObject({ found: false });

    const [genesis] =
      await db.sql`select block_hash from public.ledger_blocks where block_index = 0`;
    expect(await verify(f, genesis!.block_hash)).toMatchObject({
      valid: true,
      checks: { prev_link: true },
    });
  });

  it("detects a tampered block on an isolated copy", async () => {
    const copy = await (await import("./helpers")).openTestDb();
    try {
      const f = await copy.staff("faculty");
      const sub = await copy.subject(f);
      const sid = await copy.startSession(f, sub.id);
      const st = await copy.activatedStudent({ teacherId: f, subjectId: sub.id });
      const r = await copy.checkIn(st.userId, sid, (await copy.claim(sid)).claim!, st.deviceHash);
      await copy.sql`alter table public.attendance disable trigger attendance_append_only`;
      await copy.sql`update public.attendance set enrollment_no = 'FORGED' where id = ${r.attendance_id}`;
      const [v] = await copy.user(f, (tx) => tx`select public.verify_block(${r.block_hash}) as v`);
      expect(v!.v).toMatchObject({
        valid: false,
        checks: { block_hash: true, attendance_record: false },
      });
    } finally {
      await copy.close();
    }
  });
});
