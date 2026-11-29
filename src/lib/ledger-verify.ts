import { sha256Hex } from "./crypto";

/**
 * Mirrors the PostgreSQL hashing in supabase/migrations (private.canonical_json,
 * private.canonical_ts, private.block_hash, private.attendance_record_hash) so proofs can be
 * re-checked in the browser. Keep both sides in sync.
 */

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

/** Objects: keys sorted bytewise (ASCII keys), no whitespace. Numbers: integers only. */
export function canonicalJson(v: JsonValue): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (typeof v === "object") {
    const keys = Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k] as JsonValue)}`).join(",")}}`;
  }
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("Ledger payload numbers must be integers");
    return String(v);
  }
  return JSON.stringify(v);
}

const TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** PostgreSQL/PostgREST timestamp -> canonical UTC string YYYY-MM-DDTHH:MM:SS.USZ (microseconds kept). */
export function canonicalTs(input: string): string {
  const m = TS_RE.exec(input.trim());
  if (!m) throw new Error(`Unrecognised timestamp: ${input}`);
  const [, y, mo, d, h, mi, s, frac = "", tz = "Z"] = m;
  let offsetMin = 0;
  if (tz !== "Z") {
    const sign = tz[0] === "-" ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    offsetMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || "0"));
  }
  const ms =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) -
    offsetMin * 60_000;
  const iso = new Date(ms).toISOString().slice(0, 19);
  return `${iso}.${frac.padEnd(6, "0")}Z`;
}

export async function payloadHash(payload: JsonValue) {
  return sha256Hex(canonicalJson(payload));
}

export async function blockHash(
  index: number,
  ts: string,
  type: string,
  pHash: string,
  prevHash: string,
) {
  return sha256Hex(`${index}|${canonicalTs(ts)}|${type}|${pHash}|${prevHash}`);
}

export async function recordHash(
  blockNo: number,
  prevHash: string,
  sessionId: string,
  enrollmentNo: string,
  markedAt: string,
) {
  return sha256Hex(`${blockNo}|${prevHash}|${sessionId}|${enrollmentNo}|${canonicalTs(markedAt)}`);
}

export type LedgerBlock = {
  block_index: number;
  ts: string;
  block_type: string;
  payload: JsonValue | null;
  payload_hash: string;
  previous_hash: string;
  block_hash: string;
};

export type ChainResult = {
  valid: boolean;
  checked: number;
  firstBrokenIndex: number | null;
  reason: string | null;
};

/**
 * Verifies a contiguous slice of blocks (ascending). When payloads are hidden (null), only
 * links and block hashes are checked; the payload hash is taken as given.
 */
export async function verifyBlocks(
  blocks: LedgerBlock[],
  expectedPrevious?: string,
): Promise<ChainResult> {
  let prev =
    expectedPrevious ??
    (blocks[0]?.block_index === 0 ? "0".repeat(64) : (blocks[0]?.previous_hash ?? ""));
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    const fail = (reason: string): ChainResult => ({
      valid: false,
      checked: i + 1,
      firstBrokenIndex: b.block_index,
      reason,
    });
    if (i > 0 && b.block_index !== blocks[i - 1]!.block_index + 1)
      return fail("missing block (index gap)");
    if (b.previous_hash !== prev) return fail("previous_hash does not match the prior block");
    if (b.payload !== null && (await payloadHash(b.payload)) !== b.payload_hash)
      return fail("payload_hash does not match payload");
    if (
      (await blockHash(b.block_index, b.ts, b.block_type, b.payload_hash, b.previous_hash)) !==
      b.block_hash
    ) {
      return fail("block_hash does not match block contents");
    }
    prev = b.block_hash;
  }
  return { valid: true, checked: blocks.length, firstBrokenIndex: null, reason: null };
}
