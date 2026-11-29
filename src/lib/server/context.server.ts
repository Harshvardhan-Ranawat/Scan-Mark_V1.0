// Server-only helpers for TanStack server functions. Never import from route/client code
// except via dynamic import inside a handler.
import { createClient } from "@supabase/supabase-js";
import { getRequest } from "@tanstack/react-start/server";
import type { Database } from "@/integrations/supabase/types";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sha256Hex } from "@/lib/crypto";

export { supabaseAdmin };

export function supabaseConfig() {
  // process.env at runtime (Workers secrets/vars); import.meta.env is the build-time fallback.
  const url =
    process.env["SUPABASE_URL"] ||
    process.env["VITE_SUPABASE_URL"] ||
    (import.meta.env["VITE_SUPABASE_URL"] as string | undefined);
  const key =
    process.env["SUPABASE_PUBLISHABLE_KEY"] ||
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
    (import.meta.env["VITE_SUPABASE_PUBLISHABLE_KEY"] as string | undefined);
  if (!url || !key) throw new Error("Server is missing SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY");
  return { url, key };
}

/** A non-persistent publishable-key client (used for password sign-in on behalf of a student). */
export function publicClient() {
  const { url, key } = supabaseConfig();
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Best-effort client address for rate limiting (Cloudflare first). */
export function clientIp(): string {
  const req = getRequest();
  const h = req?.headers;
  const ip =
    h?.get("cf-connecting-ip") ||
    h?.get("x-real-ip") ||
    h?.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  return ip.slice(0, 64);
}

export async function userAgentHash(): Promise<string> {
  return sha256Hex(getRequest()?.headers.get("user-agent") ?? "");
}

export class RateLimitedError extends Error {
  constructor(message = "Too many attempts. Wait a minute and try again.") {
    super(message);
  }
}

/** Database-backed fixed-window limiter; each hit commits in its own transaction. */
export async function rateLimit(
  bucket: string,
  max: number,
  windowSeconds: number,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("rate_limit_hit", {
    _bucket: bucket,
    _max: max,
    _window_seconds: windowSeconds,
  });
  if (error) throw new Error("Rate limiter unavailable; please try again.");
  return data === true;
}

export type Rejection = { ok: false; code: string; message: string };
export const reject = (code: string, message: string): Rejection => ({ ok: false, code, message });
