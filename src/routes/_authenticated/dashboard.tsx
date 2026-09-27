import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Play, Trash2, Download, LogOut } from "lucide-react";
import { downloadCsv, fmtDate, fmtDay, fmtTime } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard — ScanMark" },
      { name: "description", content: "Manage subjects and attendance sessions." },
      { property: "og:title", content: "Dashboard — ScanMark" },
      { property: "og:description", content: "Manage subjects and attendance sessions." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");

  const subjects = useQuery({
    queryKey: ["subjects"],
    queryFn: async () => (await supabase.from("subjects").select("*").order("created_at")).data ?? [],
  });
  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: async () =>
      (await supabase.from("sessions").select("id, created_at, active, subject_id, subjects(name), attendance(count)").order("created_at", { ascending: false }).limit(50)).data ?? [],
  });

  async function addSubject(e: React.FormEvent) {
    e.preventDefault();
    const { error } = await supabase.from("subjects").insert({ name: name.trim(), code: code.trim() || null });
    if (error) { toast.error(error.message); return; }
    setName(""); setCode("");
    qc.invalidateQueries({ queryKey: ["subjects"] });
  }
  async function delSubject(id: string) {
    if (!confirm("Delete this subject and all its attendance?")) return;
    await supabase.from("subjects").delete().eq("id", id);
    qc.invalidateQueries();
  }
  async function start(subjectId: string) {
    const { data, error } = await supabase.from("sessions").insert({ subject_id: subjectId }).select("id").single();
    if (error) { toast.error(error.message); return; }
    nav({ to: "/session/$id", params: { id: data.id } });
  }
  async function exportSession(id: string, subject: string, created: string) {
    const { data } = await supabase.from("attendance").select("enrollment_no, student_name, marked_at").eq("session_id", id).order("marked_at");
    downloadCsv(`${subject}-${fmtDate(created)}.csv`, subject, data ?? []);
  }
  async function signOut() {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    nav({ to: "/auth", replace: true });
  }

  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <span className="font-display text-xl font-bold">ScanMark</span>
        <Button variant="ghost" size="sm" onClick={signOut}><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
      </header>
      <div className="mx-auto grid max-w-5xl gap-8 px-6 pb-16 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">Your subjects</h2>
          <form onSubmit={addSubject} className="mt-4 flex gap-2">
            <Input placeholder="Subject name" required value={name} onChange={(e) => setName(e.target.value)} />
            <Input placeholder="Code" className="w-28" value={code} onChange={(e) => setCode(e.target.value)} />
            <Button>Add</Button>
          </form>
          <ul className="mt-4 divide-y">
            {subjects.data?.map((s) => (
              <li key={s.id} className="flex items-center justify-between py-3">
                <div><div className="font-medium">{s.name}</div>{s.code && <div className="text-xs text-muted-foreground">{s.code}</div>}</div>
                <div className="flex gap-1">
                  <Button size="sm" onClick={() => start(s.id)}><Play className="mr-1 h-4 w-4" />Start</Button>
                  <Button size="icon" variant="ghost" onClick={() => delSubject(s.id)}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </li>
            ))}
            {subjects.data?.length === 0 && <li className="py-6 text-sm text-muted-foreground">Add your first subject to begin.</li>}
          </ul>
        </section>
        <section className="rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">Past sessions</h2>
          <ul className="mt-4 divide-y">
            {sessions.data?.map((s: any) => (
              <li key={s.id} className="flex items-center justify-between py-3">
                <button className="text-left" onClick={() => nav({ to: "/session/$id", params: { id: s.id } })}>
                  <div className="font-medium">{s.subjects?.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {fmtDay(s.created_at)}, {fmtDate(s.created_at)} · {fmtTime(s.created_at)} · {s.attendance?.[0]?.count ?? 0} present {s.active && "· live"}
                  </div>
                </button>
                <Button size="icon" variant="ghost" onClick={() => exportSession(s.id, s.subjects?.name ?? "subject", s.created_at)}><Download className="h-4 w-4" /></Button>
              </li>
            ))}
            {sessions.data?.length === 0 && <li className="py-6 text-sm text-muted-foreground">No sessions yet.</li>}
          </ul>
        </section>
      </div>
    </main>
  );
}
