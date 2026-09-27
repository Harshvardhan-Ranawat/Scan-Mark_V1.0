import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, useCallback } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Download, Square } from "lucide-react";
import { downloadCsv, fmtDate, fmtDay, fmtTime, type AttRow } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/session/$id")({
  head: () => ({
    meta: [
      { title: "Live Attendance — ScanMark" },
      { name: "description", content: "Live rotating QR code and attendance list." },
      { property: "og:title", content: "Live Attendance — ScanMark" },
      { property: "og:description", content: "Live rotating QR code and attendance list." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SessionPage,
});

function SessionPage() {
  const { id } = Route.useParams();
  const [info, setInfo] = useState<{ name: string; code: string | null; active: boolean; created_at: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [left, setLeft] = useState(10);
  const [rows, setRows] = useState<AttRow[]>([]);

  const load = useCallback(async () => {
    const { data } = await supabase.from("sessions").select("active, created_at, subjects(name, code)").eq("id", id).single();
    if (data) setInfo({ name: (data as any).subjects.name, code: (data as any).subjects.code, active: data.active, created_at: data.created_at });
    const { data: att } = await supabase.from("attendance").select("enrollment_no, student_name, marked_at").eq("session_id", id).order("marked_at", { ascending: false });
    setRows(att ?? []);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // Rotate token aligned to 10-second windows
  useEffect(() => {
    if (!info?.active) return;
    let lastWin = -1;
    const tick = async () => {
      const now = Date.now() / 1000;
      const win = Math.floor(now / 10);
      setLeft(Math.ceil((win + 1) * 10 - now));
      if (win !== lastWin) {
        lastWin = win;
        const { data } = await supabase.rpc("current_qr_token", { _session_id: id });
        if (data) setToken(data as string);
      }
    };
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [id, info?.active]);

  useEffect(() => {
    const ch = supabase
      .channel(`att-${id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "attendance", filter: `session_id=eq.${id}` }, (p) => {
        const r = p.new as AttRow;
        setRows((prev) => (prev.some((x) => x.enrollment_no === r.enrollment_no) ? prev : [r, ...prev]));
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [id]);

  async function end() {
    await supabase.from("sessions").update({ active: false }).eq("id", id);
    load();
  }

  // QR must point at the public published URL — the preview URL requires a Lovable login
  const PUBLIC_ORIGIN = "https://project--516edad0-8f4f-4e3d-b980-598369b90b69.lovable.app";
  const url = token ? `${PUBLIC_ORIGIN}/attend/${id}?t=${token}` : "";

  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Button asChild variant="ghost" size="sm"><Link to="/dashboard"><ArrowLeft className="mr-2 h-4 w-4" />Dashboard</Link></Button>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => downloadCsv(`${info?.name}-${fmtDate(info?.created_at ?? new Date())}.csv`, info?.name ?? "", [...rows].reverse())}>
            <Download className="mr-2 h-4 w-4" />Export CSV
          </Button>
          {info?.active && <Button variant="destructive" size="sm" onClick={end}><Square className="mr-2 h-4 w-4" />End session</Button>}
        </div>
      </header>
      <div className="mx-auto grid max-w-6xl gap-8 px-6 pb-16 lg:grid-cols-[1fr_380px]">
        <section className="flex flex-col items-center rounded-xl border bg-card p-8 text-center">
          <h1 className="font-display text-3xl font-bold">{info?.name}</h1>
          {info && <p className="mt-1 text-muted-foreground">{info.code ? `${info.code} · ` : ""}{fmtDay(info.created_at)}, {fmtDate(info.created_at)}</p>}
          {info?.active ? (
            <>
              <div className="mt-8 rounded-2xl bg-white p-5">
                {url ? <QRCodeSVG value={url} size={340} level="M" /> : <div className="h-[340px] w-[340px]" />}
              </div>
              <div className="mt-6 w-full max-w-sm">
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-primary transition-all duration-200" style={{ width: `${(left / 10) * 100}%` }} />
                </div>
                <p className="mt-2 text-sm text-muted-foreground">New code in {left}s · scan with your phone camera</p>
              </div>
            </>
          ) : (
            <p className="mt-10 text-muted-foreground">This session has ended.</p>
          )}
        </section>
        <section className="rounded-xl border bg-card p-6">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Present</h2>
            <span className="font-display text-3xl font-bold text-primary">{rows.length}</span>
          </div>
          <ul className="mt-4 max-h-[560px] divide-y overflow-y-auto">
            {rows.map((r) => (
              <li key={r.enrollment_no} className="py-2.5">
                <div className="flex justify-between gap-2"><span className="font-medium">{r.student_name}</span><span className="text-xs text-muted-foreground">{fmtTime(r.marked_at)}</span></div>
                <div className="text-xs text-muted-foreground">{r.enrollment_no}</div>
              </li>
            ))}
            {rows.length === 0 && <li className="py-6 text-sm text-muted-foreground">Waiting for students…</li>}
          </ul>
        </section>
      </div>
    </main>
  );
}
