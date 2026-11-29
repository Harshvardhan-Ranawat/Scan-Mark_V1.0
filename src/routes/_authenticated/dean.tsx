import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Card, Notice, RequireRole } from "@/components/AppShell";
import { DeviceRequestsPanel } from "@/components/staff/DeviceRequestsPanel";
import { FlagsPanel } from "@/components/staff/FlagsPanel";
import { StudentsPanel } from "@/components/staff/StudentsPanel";
import { ClassroomsPanel } from "@/components/staff/ClassroomsPanel";
import { pickString } from "@/lib/search";
import { PROGRAMMES } from "@/lib/config";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { unwrap } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { formatInZone } from "@/lib/export";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { decideRoleRequest } from "@/lib/staff.functions";

export const Route = createFileRoute("/_authenticated/dean")({
  validateSearch: (s: Record<string, unknown>) =>
    pickString(s, "tab", (v) =>
      ["staff", "students", "classrooms", "devices", "flags", "overview"].includes(v),
    ),
  head: () => ({
    meta: [
      { title: "Dean Dashboard — ScanMark" },
      {
        name: "description",
        content:
          "Approve sessions, approve staff accounts, manage students and devices, and review the institution overview.",
      },
    ],
  }),
  component: () => (
    <AppShell title="Dean">
      <RequireRole roles={["dean"]}>
        <Dean />
      </RequireRole>
    </AppShell>
  ),
});

function Dean() {
  const { tab } = Route.useSearch();
  return (
    <Tabs defaultValue={tab ?? "staff"}>
      <TabsList className="mb-4 flex-wrap">
        <TabsTrigger value="staff">Staff accounts</TabsTrigger>
        <TabsTrigger value="students">Students</TabsTrigger>
        <TabsTrigger value="classrooms">Classrooms</TabsTrigger>
        <TabsTrigger value="devices">Device requests</TabsTrigger>
        <TabsTrigger value="flags">Flags</TabsTrigger>
        <TabsTrigger value="overview">Overview</TabsTrigger>
      </TabsList>
      <TabsContent value="staff">
        <RoleRequests />
      </TabsContent>
      <TabsContent value="students">
        <StudentsPanel canRegister={false} />
      </TabsContent>
      <TabsContent value="classrooms">
        <ClassroomsPanel />
      </TabsContent>
      <TabsContent value="devices">
        <DeviceRequestsPanel />
      </TabsContent>
      <TabsContent value="flags">
        <FlagsPanel />
      </TabsContent>
      <TabsContent value="overview">
        <Overview />
      </TabsContent>
    </Tabs>
  );
}

function Overview() {
  const counts = useQuery({
    queryKey: ["dean-overview"],
    queryFn: async () => {
      const head = { count: "exact" as const, head: true };
      const [students, active, att, sessions, chain] = await Promise.all([
        supabase.from("students").select("id", head),
        supabase.from("students").select("id", head).not("activated_at", "is", null),
        supabase.from("attendance").select("id", head),
        supabase.rpc("session_summaries", {}),
        supabase.rpc("verify_chain"),
      ]);
      const byStatus: Record<string, number> = {};
      for (const s of sessions.data ?? []) byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
      return {
        students: students.count ?? 0,
        active: active.count ?? 0,
        attendance: att.count ?? 0,
        byStatus,
        chain: chain.data?.[0],
      };
    },
  });
  const d = counts.data;
  const stat = (label: string, v: number | string) => (
    <div className="rounded-lg border p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-display text-2xl font-bold">{v}</div>
    </div>
  );
  return (
    <div className="space-y-6">
      {d?.chain &&
        (d.chain.valid ? (
          <Notice tone="success">
            <ShieldCheck className="mr-1 inline h-4 w-4" />
            Ledger verified: {d.chain.checked} blocks recomputed, all links and hashes match.
          </Notice>
        ) : (
          <Notice tone="error">
            <ShieldAlert className="mr-1 inline h-4 w-4" />
            Ledger verification FAILED at block #{d.chain.first_broken_index}: {d.chain.reason}
          </Notice>
        ))}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stat("Students", d?.students ?? "…")}
        {stat("Activated", d?.active ?? "…")}
        {stat("Check-ins", d?.attendance ?? "…")}
        {stat("Open sessions", d?.byStatus["open"] ?? 0)}
        {stat("Finalized", d?.byStatus["finalized"] ?? 0)}
        {stat("Approved", d?.byStatus["approved"] ?? 0)}
      </div>
      <p className="text-xs text-muted-foreground">
        Session counts cover the 500 most recent sessions.
      </p>
    </div>
  );
}

function RoleRequests() {
  const qc = useQueryClient();
  const tz = useSettings().data?.institution_timezone ?? "Asia/Kolkata";
  const list = useQuery({
    queryKey: ["role-requests"],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("role_requests")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(200),
      ),
  });
  useRealtimeInvalidate("role-requests", [{ table: "role_requests" }], [["role-requests"]]);
  async function decide(id: string, approve: boolean) {
    const r = await decideRoleRequest({ data: { requestId: id, approve } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    toast.success(approve ? "Role granted" : "Request rejected");
    qc.invalidateQueries({ queryKey: ["role-requests"] });
  }
  return (
    <Card title="Staff account requests (faculty and dean)">
      <ul className="divide-y">
        {list.data?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div>
              <div className="font-medium">
                {r.full_name || r.email}{" "}
                <span className="text-xs text-muted-foreground">{r.email}</span>
              </div>
              <div className="text-xs text-muted-foreground">
                Requests{" "}
                <b>
                  {r.requested_role === "coordinator"
                    ? `Programme Coordinator — ${PROGRAMMES.find((p) => p.code === r.programme_code)?.name ?? r.programme_code}`
                    : r.requested_role === "dean"
                      ? "Dean"
                      : "Faculty"}
                </b>{" "}
                · {formatInZone(r.created_at, tz)}
              </div>
            </div>
            {r.status === "pending" ? (
              <div className="flex gap-2">
                <Button size="sm" onClick={() => decide(r.id, true)}>
                  <Check className="mr-1 h-4 w-4" />
                  Approve
                </Button>
                <Button size="sm" variant="outline" onClick={() => decide(r.id, false)}>
                  <X className="mr-1 h-4 w-4" />
                  Reject
                </Button>
              </div>
            ) : (
              <span className="text-sm capitalize text-muted-foreground">{r.status}</span>
            )}
          </li>
        ))}
        {list.data?.length === 0 && (
          <li className="py-4 text-sm text-muted-foreground">No requests.</li>
        )}
      </ul>
    </Card>
  );
}
