import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      const studentPage =
        location.pathname.startsWith("/student") || location.pathname.startsWith("/verify");
      throw redirect({
        to: "/login",
        search: { redirect: location.href, as: studentPage ? "student" : "staff" },
      });
    }
    return { user: data.user };
  },
  component: () => <Outlet />,
});
