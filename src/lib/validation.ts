import { z } from "zod";

export const ENROLLMENT_RE = /^[A-Z0-9][A-Z0-9/._-]{2,39}$/;

export function normalizeEnrollment(v: string): string {
  return v.trim().toUpperCase();
}

export const enrollmentSchema = z
  .string()
  .transform(normalizeEnrollment)
  .refine(
    (v) => ENROLLMENT_RE.test(v),
    "Enter your enrollment number exactly as issued (3–40 letters, digits, / . _ -).",
  );

export const codeSchema = z.string().trim().min(6, "Enter the activation code").max(20);
export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password is too long");
export const deviceTokenSchema = z.string().regex(/^[0-9a-f]{64}$/, "Invalid device token");
export const uuidSchema = z.string().uuid();

/**
 * Only same-origin, path-only return targets are allowed (prevents open redirects).
 * Accepts "/checkin?s=..&t=..", rejects "//evil.com", "https://..", "/\\evil", etc.
 */
export function safeReturnPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // eslint-disable-next-line no-control-regex -- reject control characters in redirect targets
  if (/[\u0000-\u001f\\]/.test(value)) return fallback;
  try {
    const u = new URL(value, "https://scanmark.invalid");
    if (u.origin !== "https://scanmark.invalid") return fallback;
    return u.pathname + u.search + u.hash;
  } catch {
    return fallback;
  }
}

export const coordinateSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    accuracy: z.number().finite().min(0).max(1_000_000).nullable(),
  })
  .nullable();
