import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "./auth";

export type Classroom = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  source: string;
};

export function useClassrooms(enabled = true) {
  return useQuery({
    queryKey: ["classrooms"],
    enabled,
    queryFn: async () =>
      unwrap(
        await supabase
          .from("classrooms")
          .select("id, name, lat, lng, accuracy_m, source")
          .eq("active", true)
          .order("name"),
      ) as Classroom[],
  });
}
