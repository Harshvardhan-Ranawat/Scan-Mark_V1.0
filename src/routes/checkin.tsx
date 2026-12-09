import { pickString } from "@/lib/search";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, MapPin, ShieldCheck, Smartphone } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Notice } from "@/components/AppShell";
import { JoinSubject } from "@/components/JoinSubject";
import { getDeviceHash, getDeviceToken } from "@/lib/device";
import { getBrowserLocation, type LocationResult } from "@/lib/geo";
import { formatInZone } from "@/lib/export";
import { LOW_ATTENDANCE_THRESHOLD } from "@/lib/config";
import {
  completeStudentProfile,
  deviceHint,
  exchangeClaim,
  performStudentCheckIn,
  requestDeviceChange,
  studentSignIn,
  type CheckInReceipt,
} from "@/lib/student.functions";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/checkin")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Mark Attendance — ScanMark" },
      {
        name: "description",
        content: "Mark your class attendance after scanning the live ScanMark QR code.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) => ({
    ...pickString(s, "s", (v) => UUID_RE.test(v)),
    ...pickString(s, "t", (v) => /^[0-9a-f]{20}$/.test(v)),
  }),
  component: CheckinPage,
});

type Info = {
  subject_name: string;
  subject_code: string;
  is_open: boolean;
  gps_required: boolean;
  gps_radius_m: number | null;
  expires_at: string;
};
type StoredClaim = { claim: string; expiresAt: string };
type Ctx = {
  is_student: boolean;
  is_staff?: boolean;
  student?: {
    id: string;
    name: string;
    enrollment_no: string;
    course: string | null;
    semester: string | null;
  };
  missing_fields?: string[];
  device_status?:
    "approved" | "pending" | "pending_other_device" | "other_device_approved" | "none";
  last_request?: { status: string; created_at: string; decided_at: string | null } | null;
  enrolled?: boolean | null;
  receipt?: CheckInReceipt | null;
};

const claimKey = (sid: string) => `scanmark_claim_${sid}`;
function readClaim(sid: string): StoredClaim | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(claimKey(sid)) ?? "null") as StoredClaim | null;
    return v && new Date(v.expiresAt).getTime() > Date.now() ? v : null;
  } catch {
    return null;
  }
}

function CheckinPage() {
  const { s: sessionId, t: token } = Route.useSearch();
  const [info, setInfo] = useState<Info | null | undefined>(undefined);
  const [claim, setClaim] = useState<StoredClaim | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [receipt, setReceipt] = useState<CheckInReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tz, setTz] = useState("Asia/Kolkata");
  const optionalLocRef = useRef<Promise<LocationResult> | null>(null);

  const returnPath = sessionId ? `/checkin?s=${sessionId}` : "/checkin";

  const loadContext = useCallback(async () => {
    if (!sessionId) return;
    const { data: sess } = await supabase.auth.getSession();
    setSignedIn(!!sess.session);
    if (!sess.session) return;
    const { data, error: e } = await supabase.rpc("my_student_context", {
      _device_hash: await getDeviceHash(),
      _session_id: sessionId,
    });
    if (e) {
      setError(e.message);
      return;
    }
    setCtx(data as unknown as Ctx);
    const c = data as unknown as Ctx;
    if (c.receipt) setReceipt(c.receipt);
    const { data: cfg } = await supabase
      .from("app_settings")
      .select("institution_timezone")
      .maybeSingle();
    if (cfg) setTz(cfg.institution_timezone);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    (async () => {
      const { data } = await supabase.rpc("checkin_info", { _session_id: sessionId });
      const row = (data as Info[] | null)?.[0] ?? null;
      setInfo(row);
      if (!row) return;
      // Exchange the 7-second QR token immediately, before it rotates; keep the claim in
      // this tab so activation/sign-in can return here.
      if (token) {
        const r = await exchangeClaim({ data: { sessionId, token } });
        if (r.ok) {
          const c = { claim: r.claim, expiresAt: r.claim_expires_at };
          try {
            sessionStorage.setItem(claimKey(sessionId), JSON.stringify(c));
          } catch {
            /* private mode */
          }
          setClaim(c);
        } else {
          setClaimError(r.message);
          setClaim(readClaim(sessionId));
        }
        window.history.replaceState(null, "", `/checkin?s=${sessionId}`);
      } else {
        setClaim(readClaim(sessionId));
      }
      await loadContext();
    })().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [sessionId, token, loadContext]);

  const readyToMark =
    !!info &&
    info.is_open &&
    !receipt &&
    !!ctx?.is_student &&
    !(ctx.missing_fields && ctx.missing_fields.length > 0) &&
    ctx.enrolled !== false &&
    ctx.device_status === "approved" &&
    !!claim;

  // Even when GPS geofencing is off, pre-fetch browser coordinates (best-effort) so
  // attendance records and Excel/CSV exports still include each student's lat/long.
  useEffect(() => {
    if (!readyToMark || info.gps_required) return;
    optionalLocRef.current ??= getBrowserLocation(6000);
  }, [readyToMark, info?.gps_required]);

  async function markPresent() {
    if (!sessionId || !claim) return;
    setBusy(true);
    setError(null);
    try {
      let location: { lat: number; lng: number; accuracy: number | null } | null = null;
      if (info?.gps_required) {
        const loc = await getBrowserLocation();
        if (!loc.ok) {
          setError(loc.message);
          return;
        }
        location = { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy };
      } else {
        const prefetched = optionalLocRef.current ? await optionalLocRef.current : null;
        const loc = prefetched?.ok ? prefetched : await getBrowserLocation(4000);
        if (loc.ok) {
          location = { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy };
        }
      }
      const r = await performStudentCheckIn({
        data: { sessionId, claim: claim.claim, deviceToken: getDeviceToken(), location },
      });
      if (!r.ok) {
        setError(r.message);
        if (["device_not_approved", "device_pending", "shared_device"].includes(r.code))
          await loadContext();
        return;
      }
      // Show success only after reading the saved row back from the database.
      const { data: saved, error: readErr } = await supabase
        .from("effective_attendance")
        .select("id, record_hash, marked_at")
        .eq("id", r.attendance_id)
        .maybeSingle();
      if (readErr || !saved || saved.record_hash !== r.record_hash) {
        setError(
          "We could not confirm that your attendance was saved. Refresh this page to check before leaving.",
        );
        return;
      }
      setReceipt(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Attendance was not saved. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!sessionId) {
    return (
      <Shell>
        <Notice tone="error">
          This attendance link is incomplete. Scan the QR code shown in class.
        </Notice>
      </Shell>
    );
  }
  if (info === undefined)
    return (
      <Shell>
        <Loading />
      </Shell>
    );
  if (info === null)
    return (
      <Shell>
        <Notice tone="error">This attendance link is not valid.</Notice>
      </Shell>
    );

  return (
    <Shell>
      <div className="text-center">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">
          {info.subject_code}
        </div>
        <h1 className="font-display text-2xl font-bold">{info.subject_name}</h1>
        {info.gps_required && (
          <p className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
            <MapPin className="h-3.5 w-3.5" />
            Location required (within {info.gps_radius_m} m)
          </p>
        )}
      </div>

      {receipt ? (
        <Receipt r={receipt} tz={tz} />
      ) : !info.is_open ? (
        <Notice tone="error">This attendance session is closed.</Notice>
      ) : signedIn === null ? (
        <Loading />
      ) : !signedIn ? (
        <SignIn
          returnPath={returnPath}
          onSignedIn={loadContext}
          claimError={claimError}
          hasClaim={!!claim}
        />
      ) : !ctx ? (
        <Loading />
      ) : !ctx.is_student ? (
        <Notice tone="error">
          {ctx.is_staff
            ? "You are signed in with a staff account on this browser. Students must mark attendance from their own phone."
            : "This login is not linked to an activated student record. Activate your student account first."}
        </Notice>
      ) : (
        <StudentPanel
          ctx={ctx}
          gpsRequired={info.gps_required}
          radius={info.gps_radius_m}
          claim={claim}
          claimError={claimError}
          busy={busy}
          error={error}
          onMark={markPresent}
          onReload={loadContext}
        />
      )}
      {error && (receipt || !ctx?.is_student) && <Notice tone="error">{error}</Notice>}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen justify-center bg-background px-4 py-8">
      <div className="w-full max-w-md space-y-5">
        <div className="flex items-center justify-center gap-2">
          <img src="/nfsu-logo.png" alt="" className="h-8 w-auto" />
          <span className="font-display font-bold">ScanMark</span>
        </div>
        {children}
      </div>
    </main>
  );
}

function Loading() {
  return (
    <div className="flex justify-center py-10 text-muted-foreground">
      <Loader2 className="h-6 w-6 animate-spin" />
    </div>
  );
}

function SignIn({
  returnPath,
  onSignedIn,
  claimError,
  hasClaim,
}: {
  returnPath: string;
  onSignedIn: () => Promise<void>;
  claimError: string | null;
  hasClaim: boolean;
}) {
  const [enrollment, setEnrollment] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    deviceHint({ data: { deviceToken: getDeviceToken() } })
      .then((r) => {
        if (r.enrollment) setEnrollment((e) => e || r.enrollment!);
      })
      .catch(() => {});
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await studentSignIn({ data: { enrollment, password } });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const { error: se } = await supabase.auth.setSession({
        access_token: r.access_token,
        refresh_token: r.refresh_token,
      });
      if (se) {
        setError(se.message);
        return;
      }
      await onSignedIn();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-card p-5">
      {!hasClaim && claimError && <Notice tone="warning">{claimError}</Notice>}
      <p className="text-sm text-muted-foreground">
        Sign in with your enrollment number to mark attendance.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="space-y-1.5">
        <Label htmlFor="enr">Enrollment number</Label>
        <Input
          id="enr"
          required
          autoComplete="username"
          value={enrollment}
          onChange={(e) => setEnrollment(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pw">Password</Label>
        <Input
          id="pw"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <Button className="w-full" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      <p className="text-center text-sm">
        <Link
          to="/activate"
          search={{ return: returnPath }}
          className="font-medium text-primary hover:underline"
        >
          First time? Activate your account
        </Link>
      </p>
    </form>
  );
}

function StudentPanel(props: {
  ctx: Ctx;
  gpsRequired: boolean;
  radius: number | null;
  claim: StoredClaim | null;
  claimError: string | null;
  busy: boolean;
  error: string | null;
  onMark: () => void;
  onReload: () => Promise<void>;
}) {
  const { ctx, claim } = props;
  const st = ctx.student!;
  const [locationOk, setLocationOk] = useState(false);
  const ready = !props.gpsRequired || locationOk;
  return (
    <div className="space-y-4">
      <div className="rounded-xl border bg-card p-5">
        <div className="text-xs text-muted-foreground">Marking attendance for</div>
        <div className="mt-1 text-lg font-semibold">{st.name}</div>
        <div className="font-mono text-sm">{st.enrollment_no}</div>
        <div className="text-sm text-muted-foreground">
          {[st.course, st.semester && `Semester ${st.semester}`].filter(Boolean).join(" · ") ||
            "Course details missing"}
        </div>
        <DeviceBadge status={ctx.device_status} />
      </div>

      {ctx.missing_fields && ctx.missing_fields.length > 0 ? (
        <ProfileForm onDone={props.onReload} />
      ) : ctx.enrolled === false ? (
        <JoinSubject onDone={props.onReload} />
      ) : ctx.device_status !== "approved" ? (
        <DeviceChange ctx={ctx} onDone={props.onReload} />
      ) : !claim ? (
        <Notice tone="warning">
          {props.claimError ?? "Your scan has expired."} Scan the QR code on the screen again.
        </Notice>
      ) : (
        <div className="space-y-3">
          {props.gpsRequired && <LocationGate radius={props.radius} onReady={setLocationOk} />}
          {props.error && <Notice tone="error">{props.error}</Notice>}
          <Button
            size="lg"
            className="h-14 w-full text-base"
            disabled={props.busy || !ready}
            onClick={props.onMark}
          >
            {props.busy ? (
              <>
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                Saving…
              </>
            ) : (
              "Mark Present"
            )}
          </Button>
          <ClaimTimer expiresAt={claim.expiresAt} />
        </div>
      )}
    </div>
  );
}

/**
 * Asks for location as soon as the student's details are shown. Mark Present stays disabled
 * until the browser returns a position; a fresh position is taken again when it is pressed.
 */
function LocationGate({
  radius,
  onReady,
}: {
  radius: number | null;
  onReady: (ok: boolean) => void;
}) {
  const [state, setState] = useState<
    | { kind: "asking" }
    | { kind: "ok"; accuracy: number | null }
    | { kind: "failed"; reason: string; message: string }
  >({ kind: "asking" });

  const ask = useCallback(async () => {
    setState({ kind: "asking" });
    onReady(false);
    const loc = await getBrowserLocation();
    if (loc.ok) {
      setState({ kind: "ok", accuracy: loc.accuracy });
      onReady(true);
    } else {
      setState({ kind: "failed", reason: loc.reason, message: loc.message });
    }
  }, [onReady]);

  useEffect(() => {
    ask();
  }, [ask]);

  return (
    <div
      className={`space-y-2 rounded-xl border p-4 text-sm ${
        state.kind === "ok"
          ? "border-primary/40 bg-primary/5"
          : state.kind === "failed"
            ? "border-destructive/40 bg-destructive/5"
            : "bg-card"
      }`}
    >
      <div className="flex items-center gap-2 font-medium">
        <MapPin className="h-4 w-4" />
        {state.kind === "ok"
          ? "Location on"
          : state.kind === "asking"
            ? "Turn on your location…"
            : "Location is required to mark attendance"}
      </div>
      {state.kind === "asking" && (
        <p className="text-muted-foreground">
          Allow location when your browser asks. You must be inside the classroom
          {radius ? ` (within ${radius} m of the teacher)` : ""}.
        </p>
      )}
      {state.kind === "ok" && (
        <p className="text-muted-foreground">
          {state.accuracy !== null ? `Accuracy about ±${Math.round(state.accuracy)} m. ` : ""}
          Your distance from the class is checked when you press Mark Present.
        </p>
      )}
      {state.kind === "failed" && (
        <>
          <p className="text-destructive">{state.message}</p>
          {state.reason === "denied" && (
            <p className="text-muted-foreground">
              Turn on your phone's Location / GPS, then in the browser tap the lock (or ⓘ) icon next
              to the address → Permissions → Location → Allow, and tap Try again.
            </p>
          )}
          <Button size="sm" variant="outline" onClick={ask}>
            Try again
          </Button>
        </>
      )}
    </div>
  );
}

function ClaimTimer({ expiresAt }: { expiresAt: string }) {
  const [left, setLeft] = useState(() =>
    Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000)),
  );
  useEffect(() => {
    const t = setInterval(
      () => setLeft(Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000))),
      1000,
    );
    return () => clearInterval(t);
  }, [expiresAt]);
  return (
    <p className="text-center text-xs text-muted-foreground">
      {left > 0 ? `Scan valid for about ${left}s` : "Scan expired — scan the QR code again"}
    </p>
  );
}

function DeviceBadge({ status }: { status: Ctx["device_status"] }) {
  const map = {
    approved: ["This device is approved", "text-primary"],
    pending: ["Device change pending approval", "text-amber-600"],
    pending_other_device: ["A device change from another browser is pending", "text-amber-600"],
    other_device_approved: ["This device is not your approved device", "text-destructive"],
    none: ["No approved device", "text-destructive"],
  } as const;
  const [label, cls] = map[status ?? "none"];
  return (
    <div className={`mt-3 inline-flex items-center gap-1.5 text-sm ${cls}`}>
      <Smartphone className="h-4 w-4" />
      {label}
    </div>
  );
}

function DeviceChange({ ctx, onDone }: { ctx: Ctx; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  if (ctx.device_status === "pending") {
    return (
      <Notice tone="warning">
        <b>Device change pending approval.</b> Your faculty or the dean must approve this browser
        before it can record attendance.
      </Notice>
    );
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await requestDeviceChange({ data: { deviceToken: getDeviceToken(), reason } });
    setBusy(false);
    if (!r.ok) {
      setMsg({ tone: "error", text: r.message });
      return;
    }
    setMsg({
      tone: "success",
      text: "Request sent. Your previous device has been disabled until your faculty or the dean decides.",
    });
    await onDone();
  }
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border bg-card p-5">
      <Notice tone="error">
        This browser is not approved for your account
        {ctx.device_status === "pending_other_device"
          ? ", and a request from another browser is already pending"
          : ""}
        . Request a device change; your faculty or the dean must approve it. Requesting disables
        your current device immediately.
      </Notice>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {ctx.device_status !== "pending_other_device" && (
        <>
          <h3 className="font-semibold">Request Device Change</h3>
          <Label htmlFor="reason">Reason (3–500 characters)</Label>
          <Textarea
            id="reason"
            required
            minLength={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Switched to new phone / browser"
          />
          <Button className="w-full" disabled={busy}>
            Submit Request for Coordinator Approval
          </Button>
        </>
      )}
    </form>
  );
}

function ProfileForm({ onDone }: { onDone: () => Promise<void> }) {
  const [course, setCourse] = useState("");
  const [semester, setSemester] = useState("");
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const r = await completeStudentProfile({ data: { course, semester } });
    if (!r.ok) {
      setErr(r.message);
      return;
    }
    await onDone();
  }
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border bg-card p-5">
      <p className="text-sm">Complete your profile once before marking attendance.</p>
      {err && <Notice tone="error">{err}</Notice>}
      <div className="space-y-1.5">
        <Label htmlFor="c">Course / stream</Label>
        <Input
          id="c"
          required
          maxLength={80}
          value={course}
          onChange={(e) => setCourse(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="s">Semester</Label>
        <Input
          id="s"
          required
          maxLength={20}
          value={semester}
          onChange={(e) => setSemester(e.target.value)}
        />
      </div>
      <Button className="w-full">Save</Button>
    </form>
  );
}

function Receipt({ r, tz }: { r: CheckInReceipt; tz: string }) {
  const pct = r.stats.percent;
  return (
    <div className="space-y-4 rounded-xl border border-primary/40 bg-card p-5">
      <div className="flex items-center gap-2 text-primary">
        <CheckCircle2 className="h-6 w-6" />
        <span className="text-lg font-semibold">
          {r.duplicate ? "Already marked present" : "Marked present"}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Student</dt>
        <dd className="font-medium">{r.student_name}</dd>
        <dt className="text-muted-foreground">Enrollment</dt>
        <dd className="font-mono">{r.enrollment_no}</dd>
        <dt className="text-muted-foreground">Subject</dt>
        <dd>
          {r.subject_name} ({r.subject_code})
        </dd>
        <dt className="text-muted-foreground">Saved at</dt>
        <dd>
          {formatInZone(r.marked_at, tz)}{" "}
          <span className="text-xs text-muted-foreground">({tz})</span>
        </dd>
        <dt className="text-muted-foreground">Attendance</dt>
        <dd>
          {pct === null
            ? "N/A (no completed sessions yet)"
            : `${pct}% of ${r.stats.completed_sessions} completed sessions`}
          {r.stats.live_sessions > 0 && (
            <span className="block text-xs text-muted-foreground">
              Live session in progress (not yet counted)
            </span>
          )}
          {pct !== null && pct < LOW_ATTENDANCE_THRESHOLD && (
            <span className="block text-xs text-destructive">
              Below {LOW_ATTENDANCE_THRESHOLD}%
            </span>
          )}
        </dd>
        <dt className="text-muted-foreground">Location</dt>
        <dd>{r.location_captured ? "Captured" : "Not captured"}</dd>
      </dl>
      <div className="space-y-1 rounded-lg bg-muted/60 p-3 font-mono text-[11px] leading-relaxed break-all">
        <div>
          <span className="text-muted-foreground">Ledger block</span> #{r.ledger_index}
        </div>
        <div>
          <span className="text-muted-foreground">Record hash</span> {r.record_hash}
        </div>
        <div>
          <span className="text-muted-foreground">Previous hash</span> {r.prev_hash}
        </div>
        <div>
          <span className="text-muted-foreground">Block hash</span> {r.block_hash}
        </div>
      </div>
      <Button asChild variant="outline" className="w-full">
        <Link to="/verify" search={{ hash: r.record_hash }}>
          <ShieldCheck className="mr-2 h-4 w-4" />
          Verify this proof
        </Link>
      </Button>
    </div>
  );
}
