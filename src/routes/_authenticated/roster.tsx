import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { ArrowLeft, Download, Upload } from "lucide-react";
import { useRoles } from "@/lib/roles";

export const Route = createFileRoute("/_authenticated/roster")({
  head: () => ({
    meta: [
      { title: "Student Roster — ScanMark" },
      { name: "description", content: "Upload the student roster and share activation codes." },
      { property: "og:title", content: "Student Roster — ScanMark" },
      { property: "og:description", content: "Upload the student roster and share activation codes." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Roster,
});

function parseCsv(text: string) {
  const rows: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells: string[] = []; let cur = ""; let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ",") { cells.push(cur); cur = ""; } else cur += c;
    }
    cells.push(cur); rows.push(cells.map((x) => x.trim()));
  }
  const [head, ...body] = rows;
  const keys = (head ?? []).map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

function Roster() {
  const qc = useQueryClient();
  const roles = useRoles();
  const [busy, setBusy] = useState(false);
  const allowed = roles.data?.some((r) => r === "coordinator" || r === "dean");

  const list = useQuery({
    queryKey: ["roster"],
    enabled: !!allowed,
    queryFn: async () =>
      (await supabase.from("students").select("id, enrollment_no, name, course, semester, activated_at, student_subjects(subject_code), student_activation(code)").order("enrollment_no")).data ?? [],
  });

  async function upload(file: File) {
    setBusy(true);
    const rows = parseCsv(await file.text());
    const { data, error } = await supabase.rpc("import_roster", { _rows: rows as any });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success(`${data} students imported`);
    qc.invalidateQueries({ queryKey: ["roster"] });
  }

  function exportCodes() {
    const esc = (v: string) => `"${(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["enrollment_no", "name", "course", "semester", "activation_code", "status"].join(",")];
    for (const s of list.data as any[]) {
      lines.push([s.enrollment_no, s.name, s.course ?? "", s.semester ?? "", s.student_activation?.code ?? "", s.activated_at ? "active" : "pending"].map(esc).join(","));
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv" }));
    a.download = "activation-codes.csv"; a.click();
  }

  if (roles.isSuccess && !allowed) return <main className="p-10 text-muted-foreground">Only program coordinators can open the roster.</main>;

  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Button asChild variant="ghost" size="sm"><Link to="/dashboard"><ArrowLeft className="mr-2 h-4 w-4" />Dashboard</Link></Button>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={exportCodes} disabled={!list.data?.length}><Download className="mr-2 h-4 w-4" />Download codes</Button>
          <Button asChild size="sm" disabled={busy}>
            <label className="cursor-pointer"><Upload className="mr-2 h-4 w-4" />Upload roster CSV
              <input type="file" accept=".csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
            </label>
          </Button>
        </div>
      </header>
      <section className="mx-auto max-w-6xl px-6 pb-16">
        <div className="rounded-xl border bg-card p-6">
          <h1 className="text-lg font-semibold">Student roster</h1>
          <p className="mt-1 text-sm text-muted-foreground">CSV columns: enrollment_no, name, course, semester, subject_codes (separate codes with ;)</p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground"><tr><th className="py-2">Enrollment</th><th>Name</th><th>Course</th><th>Sem</th><th>Subjects</th><th>Activation code</th></tr></thead>
              <tbody className="divide-y">
                {(list.data as any[] | undefined)?.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2 font-medium">{s.enrollment_no}</td><td>{s.name}</td><td>{s.course}</td><td>{s.semester}</td>
                    <td className="text-xs">{s.student_subjects?.map((x: any) => x.subject_code).join(", ")}</td>
                    <td className="font-mono">{s.activated_at ? <span className="text-primary">Activated</span> : s.student_activation?.code}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {list.data?.length === 0 && <p className="py-6 text-sm text-muted-foreground">No students yet. Upload a roster CSV.</p>}
          </div>
        </div>
      </section>
    </main>
  );
}
