import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Fallback } from "@/lib/crypto";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("pure-JS SHA-256 fallback (used on plain-http pages)", () => {
  it("matches Node for edge-length and random inputs", () => {
    const inputs = [
      "",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(64),
      "é漢字🙂",
      "x".repeat(1000),
    ].map((s) => new TextEncoder().encode(s));
    for (let i = 0; i < 50; i++) inputs.push(new Uint8Array(randomBytes(i * 7)));
    for (const b of inputs)
      expect(hex(sha256Fallback(b))).toBe(createHash("sha256").update(b).digest("hex"));
  });
});
