import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

// Device change requests live in the faculty dashboard and the dean page ("Device requests" tab).
export const Route = createFileRoute("/_authenticated/devices")({
  head: () => ({
    meta: [
      { title: "Device Requests — ScanMark" },
      { name: "description", content: "Review student device change requests." },
    ],
  }),
  beforeLoad: async ({ context }) => {
    const { data } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.user.id);
    const isDean = (data ?? []).some((r) => r.role === "dean");
    if (isDean) throw redirect({ to: "/dean", search: { tab: "devices" } });
    throw redirect({ to: "/dashboard", search: { tab: "devices" } });
  },
});
