import { describe, expect, it } from "vitest";
import { enrollmentSchema, safeReturnPath } from "@/lib/validation";

describe("safeReturnPath (open-redirect guard)", () => {
  it("keeps same-origin paths with query strings", () => {
    expect(safeReturnPath("/checkin?s=1e3a0b5c-0000-4000-8000-000000000000")).toBe(
      "/checkin?s=1e3a0b5c-0000-4000-8000-000000000000",
    );
    expect(safeReturnPath("/student")).toBe("/student");
  });
  it.each([
    "//evil.com",
    "https://evil.com",
    "/\\evil.com",
    "javascript:alert(1)",
    "evil.com",
    "/%0d%0a//x",
    "\\\\evil",
    "",
    null,
    42,
    "/\u0000x",
  ])("rejects %s", (v) => {
    const out = safeReturnPath(v, "/fallback");
    expect(out === "/fallback" || (out.startsWith("/") && !out.startsWith("//"))).toBe(true);
    expect(out).not.toMatch(/^\/\/|^https?:|evil\.com$/);
  });
});

describe("enrollment normalisation", () => {
  it("trims, upper-cases and keeps leading zeros", () => {
    expect(enrollmentSchema.parse("  0021fs001 ")).toBe("0021FS001");
  });
  it("rejects invalid formats", () => {
    expect(enrollmentSchema.safeParse("a").success).toBe(false);
    expect(enrollmentSchema.safeParse("=cmd|' /C calc'!A0").success).toBe(false);
  });
});
