import { createFileRoute } from "@tanstack/react-router";

/**
 * POST /api/cron/finalize-expired with "Authorization: Bearer <CRON_SECRET>".
 * Finalises open sessions whose time is up (system signer). Sessions are also finalised
 * lazily when the faculty QR page or dashboard loads; pg_cron is an alternative (see SETUP.md).
 */
export const Route = createFileRoute("/api/cron/finalize-expired")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env["CRON_SECRET"];
        if (!secret) return new Response("CRON_SECRET is not configured", { status: 503 });
        const { sha256Hex } = await import("@/lib/crypto");
        const given = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
        // Compare digests so timing does not depend on the secret's content.
        if ((await sha256Hex(given)) !== (await sha256Hex(secret)))
          return new Response("Unauthorized", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data, error } = await supabaseAdmin.rpc("finalize_expired_sessions");
        if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
        return Response.json({ ok: true, finalized: data });
      },
    },
  },
});
