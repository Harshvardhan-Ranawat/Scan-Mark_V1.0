import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { studentEmail } from "@/lib/student";
import { getDeviceToken } from "@/lib/device";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, ShieldCheck, ShieldAlert, User, GraduationCap, Hash, BookOpen } from "lucide-react";
import { fmtDate, fmtDay, fmtTime } from "@/lib/format";

export const Route = createFileRoute("/checkin")({
  validateSearch: z.object({ s: z.string().optional(), t: z.string().optional() }),
  head: () => ({
    meta: [
      { title: "Check In — ScanMark" },
      { name: "description", content: "Mark yourself present with one tap." },
      { property: "og:title", content: "Check In — ScanMark" },
      { property: "og:description", content: "Mark yourself present with one tap." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Checkin,
});

type Proof = { subject: string; code: string | null; marked_at: string; block_no: number; record_hash: string; prev_hash: string; percent: number };
type StudentProfile = { name: string; enrollment_no: string; course?: string | null; semester?: string | null };
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;

function Checkin() {
  const { s, t } = Route.useSearch();
  const [subject, setSubject] = useState<{ name: string; code: string | null; open: boolean } | null>(null);
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [claim, setClaim] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState<Proof | null>(null);
  const [verify, setVerify] = useState<boolean | null>(null);
  const [enr, setEnr] = useState("");
  const [pw, setPw] = useState("");
  const [device, setDevice] = useState<{ verified: boolean; request_status: string | null } | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!signedIn) return;
    supabase.rpc("device_status", { _device_token: getDeviceToken() }).then(({ data }) => {
      const d = data as any;
      if (d?.student) setDevice({ verified: d.verified, request_status: d.request_status });
    });
  }, [signedIn]);

  async function requestRebind(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { error } = await supabase.rpc("request_rebind", { _device_token: getDeviceToken(), _ua: navigator.userAgent, _reason: reason });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setDevice({ verified: false, request_status: "pending" });
  }

  useEffect(() => {
    if (!s) {
      setErr("Invalid attendance link.");
      return;
    }

    // 1. Fetch Subject & Session Info
    supabase.rpc("checkin_info", { _session_id: s }).then(({ data, error }) => {
      if (error) {
        setErr("Invalid attendance link.");
        return;
      }
      const r = (data as any[])?.[0];
      if (r) {
        setSubject({ name: r.subject_name, code: r.subject_code, open: r.open });
      } else {
        setErr("Invalid attendance link.");
      }
    });

    // 2. Claim QR Token
    if (t) {
      supabase.rpc("claim_checkin", { _session_id: s, _token: t }).then(({ data, error }) => {
        if (error) {
          setErr(error.message);
        } else {
          setClaim(data as string);
        }
      });
    } else {
      setErr("QR code token missing. Scan the QR code displayed in class.");
    }

    // 3. Load User Session and Student Profile Details
    supabase.auth.getSession().then(async ({ data }) => {
      const isUserSignedIn = !!data.session;
      setSignedIn(isUserSignedIn);

      if (data.session?.user?.id) {
        const { data: st } = await supabase
          .from("students")
          .select("name, enrollment_no, course, semester")
          .eq("user_id", data.session.user.id)
          .maybeSingle();

        if (st) {
          setStudentProfile({
            name: st.name,
            enrollment_no: st.enrollment_no,
            course: st.course,
            semester: st.semester,
          });
        }
      }
    });
  }, [s, t]);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.signInWithPassword({ email: studentEmail(enr), password: pw });
    setBusy(false);
    if (error) { setErr("Wrong enrollment number or password."); return; }
    setSignedIn(true);
    window.location.reload();
  }

  async function mark() {
    setBusy(true); setErr(null);
    const { data, error } = await supabase.rpc("check_in", { _session_id: s!, _claim: claim ?? "", _device_token: getDeviceToken() });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    if ((data as any)?.error) { setErr((data as any).error); return; }
    setProof(data as unknown as Proof);
  }

  async function doVerify() {
    const { data } = await supabase.rpc("verify_record", { _block: proof!.block_no });
    setVerify(!!(data as any)?.valid);
  }

  const next = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/checkin";

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 shadow-sm">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Live Attendance</p>
          {subject?.code && <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-xs font-semibold text-primary">{subject.code}</span>}
        </div>

        <h1 className="font-display mt-2 text-2xl font-bold">{subject?.name ?? "Loading class session..."}</h1>

        {/* Display Fetched Student Details if Signed In */}
        {signedIn && studentProfile && (
          <div className="mt-4 rounded-lg border bg-muted/40 p-3.5 space-y-1 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <User className="h-3.5 w-3.5 text-primary" />
              <span>{studentProfile.name}</span>
            </div>
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <Hash className="h-3.5 w-3.5" />
              <span>Enrollment: <strong className="text-foreground">{studentProfile.enrollment_no}</strong></span>
            </div>
            {(studentProfile.course || studentProfile.semester) && (
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <GraduationCap className="h-3.5 w-3.5" />
                <span>{[studentProfile.course, studentProfile.semester && `Sem ${studentProfile.semester}`].filter(Boolean).join(" · ")}</span>
              </div>
            )}
          </div>
        )}

        {proof ? (
          <div className="mt-8 text-center">
            <CheckCircle2 className="mx-auto h-14 w-14 text-primary" />
            <p className="mt-4 text-lg font-semibold">You're marked present</p>
            <p className="mt-2 text-sm text-muted-foreground">{fmtDay(proof.marked_at)}, {fmtDate(proof.marked_at)} at {fmtTime(proof.marked_at)}</p>
            <p className="mt-3 text-sm">Subject Attendance: <span className="font-semibold text-primary">{proof.percent}%</span></p>
            <div className="mt-6 space-y-1 rounded-lg bg-muted p-4 text-left font-mono text-xs">
              <div>Block #{proof.block_no}</div>
              <div>Hash {short(proof.record_hash)}</div>
              <div>Prev {short(proof.prev_hash)}</div>
            </div>
            <Button variant="outline" className="mt-4 w-full" onClick={doVerify}>Verify Block Integrity</Button>
            {verify === true && <p className="mt-2 flex items-center justify-center gap-1 text-sm text-primary"><ShieldCheck className="h-4 w-4" />Record verified on immutable ledger</p>}
            {verify === false && <p className="mt-2 flex items-center justify-center gap-1 text-sm text-destructive"><ShieldAlert className="h-4 w-4" />Record could not be verified</p>}
          </div>
        ) : subject && !subject.open ? (
          <p className="mt-6 text-muted-foreground">This session is closed.</p>
        ) : signedIn === false ? (
          <form onSubmit={signIn} className="mt-6 space-y-4">
            <p className="text-sm text-muted-foreground">Sign in once — your session stays active on this device.</p>
            <div className="space-y-2"><Label>Enrollment number</Label><Input required value={enr} onChange={(e) => setEnr(e.target.value)} /></div>
            <div className="space-y-2"><Label>Password</Label><Input type="password" required value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button className="w-full" disabled={busy}>Sign in</Button>
            <p className="text-center text-xs text-muted-foreground">First time? <Link to="/activate" search={{ next }} className="underline font-semibold text-primary">Activate your account</Link></p>
          </form>
        ) : device && !device.verified ? (
          <div className="mt-6 space-y-4">
            <p className="text-sm font-medium text-destructive">This device is not verified. Request approval from your program coordinator.</p>
            {device.request_status === "pending" ? (
              <p className="text-sm text-muted-foreground">Your request is waiting for approval. Reopen this page once approved.</p>
            ) : (
              <form onSubmit={requestRebind} className="space-y-3">
                {device.request_status === "rejected" && <p className="text-sm text-muted-foreground">Your last request was rejected.</p>}
                <Label>Why are you using a new phone?</Label>
                <Textarea required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                {err && <p className="text-sm text-destructive">{err}</p>}
                <Button className="w-full" disabled={busy}>Request approval</Button>
              </form>
            )}
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            {device?.request_status === "approved" && <p className="text-sm text-primary">Your device has been approved.</p>}
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button size="lg" className="w-full" disabled={busy || !claim || signedIn !== true} onClick={mark}>
              {busy ? "Marking Present..." : "Mark Present"}
            </Button>
            <p className="text-xs text-center text-muted-foreground">Timestamp & SHA-256 hash block created automatically.</p>
          </div>
        )}
      </div>
    </main>
  );
}
