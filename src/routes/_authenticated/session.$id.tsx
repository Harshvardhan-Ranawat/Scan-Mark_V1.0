import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, useCallback } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Download, Square } from "lucide-react";
import { downloadCsv, fmtDate, fmtDay, fmtTime, type AttRow } from "@/lib/format";
import { StatusBadge } from "@/components/StatusBadge";
import { useRoles } from "@/lib/roles";
import { toast } from "sonner";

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

const WINDOW = 7;

function SessionPage() {
  const { id } = Route.useParams();
  const [info, setInfo] = useState<{ name: string; code: string | null; status: string; created_at: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [left, setLeft] = useState(WINDOW);
  const [rows, setRows] = useState<AttRow[]>([]);
  const [enrolled, setEnrolled] = useState<{ enrollment_no: string; name: string }[]>([]);

  const load = useCallback(async () => {
    const { data } = await supabase.from("sessions").select("status, expires_at, created_at, subjects(name, code)").eq("id", id).single();
    if (data) {
      const sub = (data as any).subjects;
      const status = data.status === "open" && new Date(data.expires_at) <= new Date() ? "finalized" : data.status;
      setInfo({ name: sub.name, code: sub.code, status, created_at: data.created_at });
      if (sub.code) {
        const { data: en } = await supabase.from("student_subjects").select("students(enrollment_no, name)").eq("subject_code", sub.code.toUpperCase());
        setEnrolled((en ?? []).map((e: any) => e.students).filter(Boolean));
      }
    }
    const { data: att } = await supabase.from("attendance").select("enrollment_no, student_name, marked_at, ledger_index, record_hash, gps_lat, gps_lng, students(name)").eq("session_id", id).order("marked_at", { ascending: false });
    setRows(att ?? []);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // Server-timed rotation: server tells us the token and seconds left in its 7-second window
  useEffect(() => {
    if (info?.status !== "open") return;
    let deadline = 0; let stop = false; let timer: ReturnType<typeof setTimeout>;
    const fetchToken = async () => {
      const { data, error } = await supabase.rpc("qr_state", { _session_id: id });
      if (stop) return;
      const r = (data as any[])?.[0];
      if (error || !r) { timer = setTimeout(fetchToken, 1000); return; }
      if (r.status !== "open") { setToken(null); load(); return; }
      setToken(r.token);
      deadline = performance.now() + r.seconds_left * 1000;
      timer = setTimeout(fetchToken, r.seconds_left * 1000 + 30);
    };
    fetchToken();
    const tick = setInterval(() => setLeft(Math.max(0, Math.ceil((deadline - performance.now()) / 1000))), 200);
    return () => { stop = true; clearTimeout(timer); clearInterval(tick); };
  }, [id, info?.status, load]);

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

  const roles = useRoles();
  const has = (r: string) => roles.data?.includes(r);
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    supabase.auth.getUser().then(async ({ data: u }) => {
      const { data } = await supabase.from("sessions").select("teacher_id").eq("id", id).single();
      setIsOwner(!!data && data.teacher_id === u.user?.id);
    });
  }, [id]);

  async function act(fn: "end_session" | "approve_session" | "ratify_session") {
    const { error } = await supabase.rpc(fn, { _session_id: id });
    if (error) { toast.error(error.message); return; }
    toast.success(fn === "end_session" ? "Session finalized" : fn === "approve_session" ? "Session approved" : "Session ratified");
    load();
  }

  // QR must point at the public published URL — the preview URL requires a Lovable login
  const PUBLIC_ORIGIN = "https://build-your-dreams-139.lovable.app";
  const url = token ? `${PUBLIC_ORIGIN}/checkin?s=${id}&t=${token}` : "";
  const present = new Set(rows.map((r) => r.enrollment_no?.trim()?.toUpperCase()));
  const absent = enrolled.filter((e) => !present.has(e.enrollment_no?.trim()?.toUpperCase()));

  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Button asChild variant="ghost" size="sm"><Link to="/dashboard"><ArrowLeft className="mr-2 h-4 w-4" />Dashboard</Link></Button>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => downloadCsv(`${info?.name}-${fmtDate(info?.created_at ?? new Date())}.csv`, info?.name ?? "", [...rows].reverse())}>
            <Download className="mr-2 h-4 w-4" />Export CSV
          </Button>
          {info?.status === "finalized" && has("coordinator") && <Button size="sm" onClick={() => act("approve_session")}>Approve</Button>}
          {info?.status === "approved" && has("dean") && <Button size="sm" onClick={() => act("ratify_session")}>Ratify</Button>}
          {info?.status === "open" && isOwner && <Button variant="destructive" size="sm" onClick={() => act("end_session")}><Square className="mr-2 h-4 w-4" />End session</Button>}
        </div>
      </header>
      <div className="mx-auto grid max-w-6xl gap-8 px-6 pb-16 lg:grid-cols-[1fr_380px]">
        <section className="flex flex-col items-center rounded-xl border bg-card p-8 text-center">
          <div className="flex items-center gap-3"><h1 className="font-display text-3xl font-bold">{info?.name}</h1>{info && <StatusBadge status={info.status} />}</div>
          {info && <p className="mt-1 text-muted-foreground">{info.code ? `${info.code} · ` : ""}{fmtDay(info.created_at)}, {fmtDate(info.created_at)}</p>}
          {info?.status === "open" ? (
            <>
              <div className="mt-8 rounded-2xl bg-card p-5 ring-1 ring-border">
                {url ? <QRCodeSVG value={url} size={340} level="M" /> : <div className="h-[340px] w-[340px]" />}
              </div>
              <div className="mt-6 w-full max-w-sm">
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-primary transition-all duration-200" style={{ width: `${(left / WINDOW) * 100}%` }} />
                </div>
                <p className="mt-2 text-sm text-muted-foreground">New code in {left}s · scan with your phone camera</p>
              </div>
            </>
          ) : (
            <p className="mt-10 text-muted-foreground">This session has ended.</p>
          )}
        </section>
        <div className="space-y-6">
          <section className="rounded-xl border bg-card p-6">
            <div className="flex items-baseline justify-between">
              <h2 className="text-lg font-semibold">Present</h2>
              <span className="font-display text-3xl font-bold text-primary">{rows.length}</span>
            </div>
            <ul className="mt-4 max-h-[400px] divide-y overflow-y-auto">
              {rows.map((r) => (
                <li key={r.enrollment_no} className="py-2.5">
                  <div className="flex justify-between gap-2"><span className="font-medium">{r.student_name}</span><span className="text-xs text-muted-foreground">{fmtTime(r.marked_at)}</span></div>
                  <div className="flex justify-between text-xs text-muted-foreground"><span>{r.enrollment_no}</span>{r.ledger_index != null && <span className="font-mono">#{r.ledger_index} · {r.record_hash?.slice(0, 10)}</span>}</div>
                </li>
              ))}
              {rows.length === 0 && <li className="py-6 text-sm text-muted-foreground">Waiting for students…</li>}
            </ul>
          </section>
          <section className="rounded-xl border bg-card p-6">
            <div className="flex items-baseline justify-between">
              <h2 className="text-lg font-semibold">Absent</h2>
              <span className="font-display text-2xl font-bold text-muted-foreground">{absent.length}</span>
            </div>
            <ul className="mt-4 max-h-[300px] divide-y overflow-y-auto">
              {absent.map((a) => (
                <li key={a.enrollment_no} className="py-2"><div className="font-medium">{a.name}</div><div className="text-xs text-muted-foreground">{a.enrollment_no}</div></li>
              ))}
              {enrolled.length === 0 && <li className="py-4 text-sm text-muted-foreground">No students enrolled with this subject code yet.</li>}
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
