import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { ArrowLeft, Check, X, Flag } from "lucide-react";
import { useRoles } from "@/lib/roles";
import { fmtDate, fmtTime } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/devices")({
  head: () => ({
    meta: [
      { title: "Devices & Flags — ScanMark" },
      { name: "description", content: "Approve student phone changes and review flagged check-ins." },
      { property: "og:title", content: "Devices & Flags — ScanMark" },
      { property: "og:description", content: "Approve student phone changes and review flagged check-ins." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Devices,
});

function Devices() {
  const qc = useQueryClient();
  const roles = useRoles();
  const canDecide = roles.data?.some((r) => r === "coordinator" || r === "dean");

  const requests = useQuery({
    queryKey: ["rebind"],
    enabled: !!canDecide,
    queryFn: async () =>
      (await supabase.from("rebind_requests").select("id, reason, status, created_at, decided_at, decided_role, students(enrollment_no, name)").order("created_at", { ascending: false }).limit(100)).data ?? [],
  });
  const flags = useQuery({
    queryKey: ["flags"],
    queryFn: async () =>
      (await supabase.from("device_flags").select("id, kind, reason, created_at, students(enrollment_no, name), sessions(subjects(name))").order("created_at", { ascending: false }).limit(200)).data ?? [],
  });

  async function decide(id: string, approve: boolean) {
    const { error } = await supabase.rpc("decide_rebind", { _request_id: id, _approve: approve });
    if (error) { toast.error(error.message); return; }
    toast.success(approve ? "New phone approved" : "Request rejected");
    qc.invalidateQueries({ queryKey: ["rebind"] });
  }

  const pending = (requests.data as any[] | undefined)?.filter((r) => r.status === "pending") ?? [];
  const past = (requests.data as any[] | undefined)?.filter((r) => r.status !== "pending") ?? [];

  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-5xl items-center px-6 py-5">
        <Button asChild variant="ghost" size="sm"><Link to="/dashboard"><ArrowLeft className="mr-2 h-4 w-4" />Dashboard</Link></Button>
      </header>
      <div className="mx-auto grid max-w-5xl gap-8 px-6 pb-16 md:grid-cols-2">
        {canDecide && (
          <section className="rounded-xl border bg-card p-6">
            <h2 className="text-lg font-semibold">Phone change requests</h2>
            <ul className="mt-4 divide-y">
              {pending.map((r) => (
                <li key={r.id} className="py-3">
                  <div className="font-medium">{r.students?.name} <span className="text-xs text-muted-foreground">{r.students?.enrollment_no}</span></div>
                  <p className="mt-1 text-sm">{r.reason}</p>
                  <p className="text-xs text-muted-foreground">{fmtDate(r.created_at)} · {fmtTime(r.created_at)}</p>
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" onClick={() => decide(r.id, true)}><Check className="mr-1 h-4 w-4" />Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => decide(r.id, false)}><X className="mr-1 h-4 w-4" />Reject</Button>
                  </div>
                </li>
              ))}
              {pending.length === 0 && <li className="py-6 text-sm text-muted-foreground">No pending requests.</li>}
            </ul>
            {past.length > 0 && (
              <>
                <h3 className="mt-6 text-sm font-semibold text-muted-foreground">Decided</h3>
                <ul className="mt-2 divide-y text-sm">
                  {past.slice(0, 20).map((r) => (
                    <li key={r.id} className="flex justify-between py-2">
                      <span>{r.students?.name}</span>
                      <span className="capitalize text-muted-foreground">{r.status} by {r.decided_role}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
        <section className="rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">Flags</h2>
          <ul className="mt-4 divide-y">
            {(flags.data as any[] | undefined)?.map((f) => (
              <li key={f.id} className="py-3">
                <div className="flex items-center gap-2 font-medium"><Flag className="h-4 w-4 text-destructive" />{f.students?.name} <span className="text-xs text-muted-foreground">{f.students?.enrollment_no}</span></div>
                <p className="mt-1 text-sm">{f.reason}</p>
                <p className="text-xs text-muted-foreground">{f.sessions?.subjects?.name ? `${f.sessions.subjects.name} · ` : ""}{fmtDate(f.created_at)} · {fmtTime(f.created_at)}</p>
              </li>
            ))}
            {flags.data?.length === 0 && <li className="py-6 text-sm text-muted-foreground">No flags.</li>}
          </ul>
        </section>
      </div>
    </main>
  );
}
