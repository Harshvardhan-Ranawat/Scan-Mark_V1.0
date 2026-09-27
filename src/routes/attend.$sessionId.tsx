import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2 } from "lucide-react";
import { fmtDate, fmtDay, fmtTime } from "@/lib/format";

export const Route = createFileRoute("/attend/$sessionId")({
  validateSearch: z.object({ t: z.string().optional() }),
  head: () => ({
    meta: [
      { title: "Mark Attendance — ScanMark" },
      { name: "description", content: "Enter your enrollment number to mark attendance." },
      { property: "og:title", content: "Mark Attendance — ScanMark" },
      { property: "og:description", content: "Enter your enrollment number to mark attendance." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Attend,
});

function Attend() {
  const { sessionId } = Route.useParams();
  const { t } = Route.useSearch();
  const [subject, setSubject] = useState<{ name: string; code: string | null; active: boolean } | null>(null);
  const [enr, setEnr] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [claim, setClaim] = useState<string | null>(null);

  useEffect(() => {
    supabase.rpc("session_info", { _session_id: sessionId }).then(({ data }) => {
      const r = (data as any[])?.[0];
      if (r) setSubject({ name: r.subject_name, code: r.subject_code, active: r.active });
      else setErr("Invalid attendance link.");
    });
    supabase.rpc("claim_attendance", { _session_id: sessionId, _token: t ?? "" }).then(({ data, error }) => {
      if (error) setErr(error.message);
      else setClaim(data as string);
    });
  }, [sessionId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { data, error } = await supabase.rpc("mark_attendance", { _session_id: sessionId, _token: claim ?? "", _enrollment: enr, _name: name });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setDone(data as string);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Attendance for</p>
        <h1 className="font-display mt-1 text-2xl font-bold">{subject?.name ?? "…"}</h1>
        {subject?.code && <p className="text-sm text-muted-foreground">{subject.code}</p>}
        {done ? (
          <div className="mt-8 text-center">
            <CheckCircle2 className="mx-auto h-14 w-14 text-primary" />
            <p className="mt-4 text-lg font-semibold">You're marked present</p>
            <p className="mt-2 text-sm text-muted-foreground">{fmtDay(done)}, {fmtDate(done)} at {fmtTime(done)}</p>
          </div>
        ) : subject && !subject.active ? (
          <p className="mt-6 text-muted-foreground">This session has ended.</p>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div className="space-y-2"><Label>Enrollment number</Label><Input required maxLength={40} value={enr} onChange={(e) => setEnr(e.target.value)} autoFocus /></div>
            <div className="space-y-2"><Label>Full name</Label><Input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></div>
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button className="w-full" disabled={busy || !subject || !claim}>Mark present</Button>
            <p className="text-xs text-muted-foreground">Time, day and date are recorded automatically.</p>
          </form>
        )}
      </div>
    </main>
  );
}
