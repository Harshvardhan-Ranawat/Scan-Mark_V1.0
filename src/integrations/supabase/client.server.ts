// Server-side Supabase client with the service-role (secret) key - bypasses RLS.
// SECURITY: only for trusted server-side operations after the caller has been authorised.
// The key is read from server secret storage (SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY);
// there is deliberately no fallback to the publishable key.
// Load inside server handlers: const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types";

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );

    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    // New secret keys are opaque strings, not bearer JWTs; legacy service_role keys are JWTs.
    if (isNewSupabaseApiKey(supabaseKey)) {
      const auth = headers.get("Authorization") || headers.get("authorization");
      if (auth === `Bearer ${supabaseKey}`) {
        headers.delete("Authorization");
        headers.delete("authorization");
      }
    } else if (!headers.has("Authorization") && !headers.has("authorization")) {
      headers.set("Authorization", `Bearer ${supabaseKey}`);
    }

    headers.set("apikey", supabaseKey);
    const cleanedInit = { ...init };
    delete (cleanedInit as { headers?: unknown }).headers;
    return fetch(input, { ...cleanedInit, headers });
  };
}

function createSupabaseAdminClient() {
  const SUPABASE_URL =
    process.env["SUPABASE_URL"] ||
    process.env["VITE_SUPABASE_URL"] ||
    (import.meta.env["VITE_SUPABASE_URL"] as string | undefined);
  const SERVICE_KEY =
    process.env["SUPABASE_SERVICE_ROLE_KEY"] || process.env["SUPABASE_SECRET_KEY"];

  if (!SUPABASE_URL || !SERVICE_KEY) {
    const missing = [
      ...(!SUPABASE_URL ? ["SUPABASE_URL"] : []),
      ...(!SERVICE_KEY ? ["SUPABASE_SERVICE_ROLE_KEY"] : []),
    ];
    const message = `Missing server secret(s): ${missing.join(", ")}. Add them to the server environment (never to VITE_ variables).`;
    console.error(`[Supabase] ${message}`);
    throw new Error(message);
  }
  if (SERVICE_KEY.startsWith("sb_publishable_")) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY is set to a publishable key; use the secret/service_role key.",
    );
  }

  return createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    global: {
      fetch: createSupabaseFetch(SERVICE_KEY),
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

let _supabaseAdmin: ReturnType<typeof createSupabaseAdminClient> | undefined;

export const supabaseAdmin = new Proxy({} as ReturnType<typeof createSupabaseAdminClient>, {
  get(_, prop, receiver) {
    if (!_supabaseAdmin) _supabaseAdmin = createSupabaseAdminClient();
    return Reflect.get(_supabaseAdmin, prop, receiver);
  },
});
