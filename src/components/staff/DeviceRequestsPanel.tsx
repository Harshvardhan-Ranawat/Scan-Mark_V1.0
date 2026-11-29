import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { unwrap } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { formatInZone } from "@/lib/export";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { decideRebind } from "@/lib/staff.functions";

/** Device change requests visible to the caller (faculty: their students; dean: all). */
export function DeviceRequestsPanel() {
  const qc = useQueryClient();
  const tz = useSettings().data?.institution_timezone ?? "Asia/Kolkata";
  const list = useQuery({
    queryKey: ["rebind"],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("rebind_requests")
          .select(
            "id, reason, status, created_at, decided_at, decided_role, students(enrollment_no, name)",
          )
          .order("created_at", { ascending: false })
          .limit(200),
      ),
  });
  useRealtimeInvalidate("rebind", [{ table: "rebind_requests" }], [["rebind"]]);
  async function decide(id: string, approve: boolean) {
    const r = await decideRebind({ data: { requestId: id, approve } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    toast.success(approve ? "New device approved" : "Request rejected");
    qc.invalidateQueries({ queryKey: ["rebind"] });
  }
  type Row = NonNullable<typeof list.data>[number];
  const name = (r: Row) => r.students as { name: string; enrollment_no: string } | null;
  const pending = (list.data ?? []).filter((r) => r.status === "pending");
  const past = (list.data ?? []).filter((r) => r.status !== "pending");
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card title="Pending">
        <ul className="divide-y">
          {pending.map((r) => (
            <li key={r.id} className="py-3">
              <div className="font-medium">
                {name(r)?.name}{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  {name(r)?.enrollment_no}
                </span>
              </div>
              <p className="mt-1 text-sm">{r.reason}</p>
              <p className="text-xs text-muted-foreground">{formatInZone(r.created_at, tz)}</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => decide(r.id, true)}>
                  <Check className="mr-1 h-4 w-4" />
                  Approve
                </Button>
                <Button size="sm" variant="outline" onClick={() => decide(r.id, false)}>
                  <X className="mr-1 h-4 w-4" />
                  Reject
                </Button>
              </div>
            </li>
          ))}
          {pending.length === 0 && (
            <li className="py-4 text-sm text-muted-foreground">No pending requests.</li>
          )}
        </ul>
      </Card>
      <Card title="Decided">
        <ul className="divide-y text-sm">
          {past.slice(0, 50).map((r) => (
            <li key={r.id} className="flex justify-between gap-2 py-2">
              <span>
                {name(r)?.name}{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  {name(r)?.enrollment_no}
                </span>
              </span>
              <span className="capitalize text-muted-foreground">
                {r.status} by {r.decided_role}
              </span>
            </li>
          ))}
          {past.length === 0 && <li className="py-4 text-muted-foreground">None yet.</li>}
        </ul>
      </Card>
    </div>
  );
}
