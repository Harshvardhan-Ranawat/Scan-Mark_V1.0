import { randomHex, sha256Hex } from "./crypto";

const KEY = "scanmark_device_token_v2";

/**
 * Browser-only. A random 256-bit token identifying this browser installation (not a physical
 * phone). Only its SHA-256 is stored server-side. Clearing site data creates a new token,
 * which then needs approval from the student's faculty or the dean.
 */
export function getDeviceToken(): string {
  let t: string | null = null;
  try {
    t = localStorage.getItem(KEY);
  } catch {
    // Storage blocked: fall through to an in-memory token for this page view.
  }
  if (!t || !/^[0-9a-f]{64}$/.test(t)) {
    t = randomHex(32);
    try {
      localStorage.setItem(KEY, t);
    } catch {
      // ignore
    }
  }
  return t;
}

export function getDeviceHash(): Promise<string> {
  return sha256Hex(getDeviceToken());
}
