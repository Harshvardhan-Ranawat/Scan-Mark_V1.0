import { useEffect } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

type Sub = { table: string; event?: "INSERT" | "UPDATE" | "DELETE" | "*"; filter?: string };

/**
 * Subscribes to Postgres changes (RLS-filtered by Supabase Realtime) and, on any event,
 * invalidates the given persisted queries so the UI re-reads saved rows. Also refetches
 * whenever the channel (re)connects, and removes the channel on unmount.
 */
export function useRealtimeInvalidate(name: string, subs: Sub[], keys: QueryKey[], enabled = true) {
  const qc = useQueryClient();
  const subsKey = JSON.stringify(subs);
  const keysKey = JSON.stringify(keys);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => keys.forEach((k) => qc.invalidateQueries({ queryKey: k }));
    let channel = supabase.channel(`${name}-${Math.random().toString(36).slice(2)}`);
    for (const s of subs) {
      channel = channel.on(
        "postgres_changes" as never,
        {
          event: s.event ?? "*",
          schema: "public",
          table: s.table,
          ...(s.filter ? { filter: s.filter } : {}),
        } as never,
        refresh,
      );
    }
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") refresh();
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", refresh);
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, subsKey, keysKey, enabled, qc]);
}
