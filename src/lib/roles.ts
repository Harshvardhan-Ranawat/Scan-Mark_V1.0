import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function useRoles() {
  return useQuery({
    queryKey: ["my-roles"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return [];

      try {
        await supabase.rpc("ensure_staff_role");
      } catch {
        // ignore rpc error if function missing
      }

      const { data } = await supabase.from("user_roles").select("role").eq("user_id", u.user.id);
      const roles = (data ?? []).map((r) => r.role as string);

      if (roles.length === 0) {
        // Auto-assign faculty role for staff users so they get immediate dashboard access
        await supabase.from("user_roles").upsert(
          { user_id: u.user.id, role: "faculty" },
          { onConflict: "user_id,role" }
        );
        return ["faculty"];
      }

      return roles;
    },
  });
}
