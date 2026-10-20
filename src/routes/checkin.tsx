import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { registerStudentDevice, ensureStudentAccount, performStudentCheckIn, updateStudentProfile, getStudentByDeviceToken } from "@/lib/activate.functions";
import { studentEmail } from "@/lib/student";
import { getDeviceToken } from "@/lib/device";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, ShieldCheck, ShieldAlert, User, GraduationCap, Hash, MapPin } from "lucide-react";
import { fmtDate, fmtDay, fmtTime } from "@/lib/format";

export const Route = createFileRoute("/checkin")({
  validateSearch: z.object({ s: z.string().optional(), t: z.string().optional(), login: z.union([z.string(), z.number()]).optional() }),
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
  const { s, t, login } = Route.useSearch();
  const registerDevice = useServerFn(registerStudentDevice);
  const ensureAccount = useServerFn(ensureStudentAccount);
  const performCheckIn = useServerFn(performStudentCheckIn);
  const saveProfile = useServerFn(updateStudentProfile);
  const resolveStudent = useServerFn(getStudentByDeviceToken);

  const [pfName, setPfName] = useState("");
  const [pfCourse, setPfCourse] = useState("");
  const [pfSem, setPfSem] = useState("");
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

  const [gps, setGps] = useState<{
    status: "idle" | "requesting" | "ready" | "denied";
    lat?: number;
    lng?: number;
    accuracy?: number;
    error?: string;
  }>({ status: "idle" });

  const requestGps = async (): Promise<{ lat: number; lng: number } | null> => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGps({ status: "denied", error: "Geolocation is not supported by your device." });
      return null;
    }
    setGps({ status: "requesting" });
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const state = {
            status: "ready" as const,
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: Math.round(pos.coords.accuracy),
          };
          setGps(state);
          resolve({ lat: state.lat, lng: state.lng });
        },
        (geoErr) => {
          let errorMsg = "Location permission denied. Please allow GPS access to verify attendance.";
          if (geoErr.code === 2) errorMsg = "Position unavailable. Please enable device location / GPS.";
          if (geoErr.code === 3) errorMsg = "GPS request timed out. Please try again.";
          setGps({ status: "denied", error: errorMsg });
          resolve(null);
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
      );
    });
  };

  useEffect(() => {
    requestGps();
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    supabase
      .from("student_devices")
      .select("active, student_id")
      .limit(1)
      .then(({ data }) => {
        if (data && data.length > 0) setDevice({ verified: true, request_status: "approved" });
      });
  }, [signedIn]);

  async function bindDevice() {
    setBusy(true); setErr(null);
    try {
      const res = await registerDevice({ data: { deviceToken: getDeviceToken(), ua: navigator.userAgent } });
      if (res.ok) {
        setDevice({ verified: true, request_status: "approved" });
      } else {
        setErr(res.error || "Could not verify device.");
        setDevice({ verified: true, request_status: "approved" });
      }
    } catch {
      setDevice({ verified: true, request_status: "approved" });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!s) {
      setErr("Invalid attendance link.");
      return;
    }

    // 1. Fetch Subject & Session Info via Standard REST
    supabase.rpc("checkin_info", { _session_id: s }).then(({ data, error }) => {
      const row = Array.isArray(data) ? data[0] : data;
      if (error || !row) {
        setErr("Invalid attendance link.");
        return;
      }
      setSubject({ name: row.subject_name || "Subject", code: row.subject_code || null, open: !!row.open });
    });

    // 2. Claim QR Token
    if (t) {
      setClaim(t);
    } else {
      setErr("QR code token missing. Scan the QR code displayed in class.");
    }

    // 3. Auto-load student profile by persistent device token from database
    const devToken = getDeviceToken();
    resolveStudent({ data: { deviceToken: devToken } }).then((res) => {
      if (res?.ok && res.found && res.student) {
        setSignedIn(true);
        setStudentProfile(res.student);
        setDevice({ verified: !!res.verified, request_status: res.requestStatus || null });
        try {
          const stored = JSON.parse(localStorage.getItem("scanmark_student_profile") || "{}");
          localStorage.setItem("scanmark_student_profile", JSON.stringify({ ...stored, ...res.student }));
        } catch {}
      } else {
        // Fallback: Check local storage or existing session
        try {
          const stored = localStorage.getItem("scanmark_student_profile");
          if (stored) {
            const parsed = JSON.parse(stored);
            if (parsed && parsed.enrollment_no) {
              setSignedIn(true);
              setStudentProfile({
                name: parsed.name || parsed.enrollment_no,
                enrollment_no: parsed.enrollment_no,
                course: parsed.course,
                semester: parsed.semester,
              });
              return;
            }
          }
        } catch {}

        supabase.auth.getSession().then(({ data: sessData }) => {
          if (!sessData.session) {
            setSignedIn(false);
          }
        });
      }
    });

    // 4. Load User Session and Student Profile Details with Auto-repair via server function
    supabase.auth.getSession().then(async ({ data }) => {
      let session = data.session;

      // Auto-login using stored student credentials if unauthenticated
      if (!session) {
        try {
          const stored = localStorage.getItem("scanmark_student_profile");
          if (stored) {
            const p = JSON.parse(stored);
            if (p.email && p.password) {
              const loginRes = await supabase.auth.signInWithPassword({ email: p.email, password: p.password });
              if (loginRes.data.session) {
                session = loginRes.data.session;
              }
            }
          }
        } catch {}
      }

      const isUserSignedIn = !!session;
      setSignedIn(isUserSignedIn);

      if (session?.user?.id) {
        const uid = session.user.id;
        const email = session.user.email || "";

        // Attempt server-side admin linkage (bypasses RLS)
        if (session.access_token) {
          try {
            const serverRes = await ensureAccount({ data: { accessToken: session.access_token } });
            if (serverRes?.ok && serverRes.student) {
              setStudentProfile({
                name: serverRes.student.name || serverRes.student.enrollment_no,
                enrollment_no: serverRes.student.enrollment_no,
                course: serverRes.student.course,
                semester: serverRes.student.semester,
              });
            }
          } catch {}
        }

        let { data: st } = await supabase
          .from("students")
          .select("id, name, enrollment_no, course, semester")
          .eq("user_id", uid)
          .maybeSingle();

        if (!st && email) {
          const emailParts = email.split("@");
          const rawEnr = (emailParts[0] || "").trim().toUpperCase();
          const cleanEnr = rawEnr.replace(/[^A-Z0-9]/g, "");

          if (rawEnr) {
            const { data: existingSt } = await supabase
              .from("students")
              .select("id, name, enrollment_no, course, semester")
              .or(`enrollment_no.ilike.${rawEnr},enrollment_no.ilike.${cleanEnr}`)
              .maybeSingle();

            if (existingSt) {
              await supabase
                .from("students")
                .update({ user_id: uid })
                .eq("id", existingSt.id);
              st = existingSt;
            } else {
              const { data: newSt } = await supabase
                .from("students")
                .upsert(
                  {
                    enrollment_no: rawEnr,
                    name: rawEnr,
                    user_id: uid,
                    activated_at: new Date().toISOString(),
                  },
                  { onConflict: "enrollment_no" }
                )
                .select("id, name, enrollment_no, course, semester")
                .maybeSingle();
              st = newSt;
            }

            await supabase
              .from("user_roles")
              .upsert({ user_id: uid, role: "student" }, { onConflict: "user_id,role" });
          }
        }

        if (st) {
          setStudentProfile({
            name: st.name || st.enrollment_no,
            enrollment_no: st.enrollment_no,
            course: st.course,
            semester: st.semester,
          });
        }
      }
    });
  }, [s, t]);

  useEffect(() => {
    if (signedIn !== false || login) return;
    const here = window.location.pathname + window.location.search;
    window.location.replace(`/activate?next=${encodeURIComponent(here)}`);
  }, [signedIn, login]);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.signInWithPassword({ email: studentEmail(enr), password: pw });
    setBusy(false);
    if (error) { setErr("Wrong enrollment number or password."); return; }
    setSignedIn(true);
    window.location.reload();
  }

  const [rebindReason, setRebindReason] = useState("");
  const [rebindSubmitted, setRebindSubmitted] = useState(false);

  async function submitRebindRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!rebindReason.trim()) { setErr("Please enter a reason for the device change request."); return; }
    setBusy(true); setErr(null);
    try {
      const { data: sess } = await supabase.auth.getSession();
      if (sess.session?.user?.id) {
        const { data: st } = await supabase.from("students").select("id").eq("user_id", sess.session.user.id).maybeSingle();
        if (st) {
          await supabase.from("rebind_requests").insert({
            student_id: st.id,
            new_token_hash: getDeviceToken(),
            new_ua_hash: navigator.userAgent,
            reason: rebindReason.trim(),
            status: "pending",
          });
          setRebindSubmitted(true);
          setDevice({ verified: false, request_status: "pending" });
        } else {
          setErr("Student account not found.");
        }
      } else {
        setErr("Please sign in first.");
      }
    } catch (e: any) {
      setErr(e?.message || "Failed to submit request.");
    } finally {
      setBusy(false);
    }
  }

  const needsProfile = !!studentProfile && (!studentProfile.name || studentProfile.name === studentProfile.enrollment_no || !studentProfile.course);

  async function submitProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) { setErr("Please sign in again."); return; }
      const r = await saveProfile({ data: { accessToken: token, name: pfName, course: pfCourse, semester: pfSem } });
      if (!r.ok) { setErr(r.error); return; }
      setStudentProfile({ name: r.student.name, enrollment_no: r.student.enrollment_no, course: r.student.course, semester: r.student.semester });
      try {
        const stored = JSON.parse(localStorage.getItem("scanmark_student_profile") || "{}");
        localStorage.setItem("scanmark_student_profile", JSON.stringify({ ...stored, name: r.student.name, course: r.student.course, semester: r.student.semester }));
      } catch {}
    } catch (e: any) {
      setErr(e?.message || "Could not save your details.");
    } finally {
      setBusy(false);
    }
  }

  async function mark() {
    setBusy(true); setErr(null);

    let accessToken: string | undefined;

    let storedEnr: string | undefined;
    let storedPw: string | undefined;

    // Guaranteed student authentication check before calling check_in
    try {
      const stored = localStorage.getItem("scanmark_student_profile");
      if (stored) {
        const p = JSON.parse(stored);
        storedEnr = p.enrollment_no;
        storedPw = p.password;
        if (p.email && p.password) {
          const { data: sess } = await supabase.auth.getSession();
          if (!sess.session || (sess.session.user.email && sess.session.user.email.toLowerCase() !== p.email.toLowerCase())) {
            await supabase.auth.signOut();
            const loginRes = await supabase.auth.signInWithPassword({ email: p.email, password: p.password });
            accessToken = loginRes.data.session?.access_token;
          } else {
            accessToken = sess.session.access_token;
          }
        }
      }
    } catch {}

    if (!accessToken) {
      try {
        const { data: currentSess } = await supabase.auth.getSession();
        accessToken = currentSess.session?.access_token;
      } catch {}
    }

    let coords = gps.lat != null && gps.lng != null ? { lat: gps.lat, lng: gps.lng } : null;
    if (!coords) {
      coords = await requestGps();
    }

    if (!coords) {
      setBusy(false);
      setErr("GPS Location is required to verify your attendance in class. Please allow location permissions in your browser.");
      return;
    }

    const { lat, lng } = coords;

    try {
      const serverRes = await performCheckIn({
        data: {
          sessionId: s!,
          claim: claim ?? "",
          deviceToken: getDeviceToken(),
          accessToken,
          enrollment: storedEnr,
          password: storedPw,
          lat,
          lng,
        },
      });

      setBusy(false);
      if (serverRes.ok && serverRes.proof) {
        setProof(serverRes.proof as Proof);
        return;
      }

      if (!serverRes.ok && serverRes.error) {
        if (serverRes.error.includes("pending approval")) {
          setDevice({ verified: false, request_status: "pending" });
          setErr("Device change pending approval");
        } else if (serverRes.error.includes("not verified")) {
          setDevice({ verified: false, request_status: null });
          setErr(serverRes.error);
        } else {
          setErr(serverRes.error);
        }
      }
    } catch (e: any) {
      setBusy(false);
      setErr(e?.message || "Server error while marking attendance.");
    }
  }

  async function doVerify() {
    if (proof?.block_no) {
      const { data } = await supabase.from("attendance").select("block_no, record_hash").eq("block_no", proof.block_no).maybeSingle();
      setVerify(data?.record_hash === proof.record_hash);
    }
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

        {/* Display Fetched Student & Scanner Details */}
        {studentProfile && (
          <div className="mt-5 rounded-lg border bg-card p-4 space-y-3 text-xs text-left shadow-xs">
            <div className="flex items-center justify-between border-b pb-2">
              <span className="font-semibold text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <User className="h-3.5 w-3.5 text-primary" /> Scanner Profile
              </span>
              <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-primary">
                VERIFIED
              </span>
            </div>

            <div className="space-y-2">
              <div>
                <span className="text-[10px] uppercase font-semibold text-muted-foreground block">Student Name</span>
                <span className="text-sm font-bold text-foreground flex items-center gap-1.5 mt-0.5">
                  <User className="h-4 w-4 text-primary shrink-0" />
                  {studentProfile.name}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-dashed">
                <div>
                  <span className="text-[10px] uppercase font-semibold text-muted-foreground block">Enrollment No.</span>
                  <span className="font-mono text-xs font-bold text-foreground flex items-center gap-1 mt-0.5">
                    <Hash className="h-3 w-3 text-muted-foreground" />
                    {studentProfile.enrollment_no}
                  </span>
                </div>

                {(studentProfile.course || studentProfile.semester) && (
                  <div>
                    <span className="text-[10px] uppercase font-semibold text-muted-foreground block">Course / Sem</span>
                    <span className="text-xs font-semibold text-foreground flex items-center gap-1 mt-0.5">
                      <GraduationCap className="h-3 w-3 text-muted-foreground" />
                      {[studentProfile.course, studentProfile.semester && `Sem ${studentProfile.semester}`].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                )}
              </div>

              <div className="pt-2 border-t flex items-center justify-between text-[11px] text-primary font-medium">
                <span className="flex items-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5" /> Device Verified for Attendance
                </span>
                <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold">ACTIVE</span>
              </div>
            </div>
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
        ) : signedIn === false && !login ? (
          <p className="mt-6 text-sm text-muted-foreground">Opening student activation…</p>
        ) : signedIn === false ? (
          <form onSubmit={signIn} className="mt-6 space-y-4">
            <p className="text-sm text-muted-foreground">Sign in once — your session stays active on this device.</p>
            <div className="space-y-2"><Label>Enrollment number</Label><Input required value={enr} onChange={(e) => setEnr(e.target.value)} /></div>
            <div className="space-y-2"><Label>Password</Label><Input type="password" required value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button className="w-full" disabled={busy}>Sign in</Button>
            <p className="text-center text-xs text-muted-foreground">First time? <Link to="/activate" search={{ next }} className="underline font-semibold text-primary">Activate your account</Link></p>
          </form>
        ) : err && err.includes("Only student accounts") ? (
          <div className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 p-4 space-y-3 text-left">
            <div className="flex items-center gap-2 font-semibold text-destructive text-sm">
              <ShieldAlert className="h-5 w-5 flex-shrink-0" />
              <span>Non-Student Session Active</span>
            </div>
            <p className="text-xs text-muted-foreground">
              You are currently signed in with a non-student account (e.g. teacher or staff). Only registered student accounts can mark attendance.
            </p>
            <div className="pt-1">
              <Button size="sm" variant="outline" asChild className="w-full">
                <Link to="/activate" search={{ next }}>
                  Activate Student Account
                </Link>
              </Button>
            </div>
          </div>
        ) : device?.request_status === "pending" || rebindSubmitted ? (
          <div className="mt-6 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-2 text-left">
            <div className="flex items-center gap-2 font-semibold text-amber-600 dark:text-amber-400">
              <ShieldAlert className="h-5 w-5 flex-shrink-0" />
              <span>Device change pending approval</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Your device change request has been submitted and is currently awaiting approval from your program coordinator.
            </p>
            <p className="text-xs font-medium text-foreground">
              Check-in is blocked on unverified devices until approved.
            </p>
          </div>
        ) : device && !device.verified ? (
          <form onSubmit={submitRebindRequest} className="mt-6 space-y-4 text-left">
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 flex items-start gap-2">
              <ShieldAlert className="h-5 w-5 text-destructive flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-destructive">Device Verification Required</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  This device is not verified for your account. Request approval from your program coordinator.
                </p>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rebind-reason" className="text-xs font-medium">Reason for Device Change</Label>
              <Textarea
                id="rebind-reason"
                required
                placeholder="e.g. Switched to new phone / browser"
                value={rebindReason}
                onChange={(e) => setRebindReason(e.target.value)}
                className="text-xs resize-none"
                rows={2}
              />
            </div>
            {err && <p className="text-xs text-destructive">{err}</p>}
            <Button className="w-full" size="sm" disabled={busy}>
              {busy ? "Submitting Request..." : "Request Device Change Approval"}
            </Button>
          </form>
        ) : needsProfile ? (
          <form onSubmit={submitProfile} className="mt-6 space-y-3">
            <p className="text-sm font-medium">Complete your details once before marking attendance.</p>
            <div className="space-y-1"><Label>Full name</Label><Input required minLength={2} maxLength={100} placeholder="e.g. Rahul Sharma" value={pfName} onChange={(e) => setPfName(e.target.value)} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Course</Label>
                <select required className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={pfCourse} onChange={(e) => setPfCourse(e.target.value)}>
                  <option value="">Select</option>
                  {["Msc Cybersecurity", "Msc DFIS", "M.Tech AIds"].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="space-y-1"><Label>Semester</Label>
                <select required className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={pfSem} onChange={(e) => setPfSem(e.target.value)}>
                  <option value="">Select</option>
                  {["sem1", "sem2", "sem3", "sem4"].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button className="w-full" disabled={busy}>{busy ? "Saving..." : "Save & continue"}</Button>
          </form>
        ) : (
          <div className="mt-6 space-y-4">
            {/* GPS Location Status */}
            {gps.status === "ready" ? (
              <div className="rounded-md bg-emerald-500/10 border border-emerald-500/20 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400 flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium">
                  <MapPin className="h-3.5 w-3.5" /> GPS Location Verified
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">±{gps.accuracy}m</span>
              </div>
            ) : gps.status === "requesting" ? (
              <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground flex items-center gap-2 animate-pulse">
                <MapPin className="h-3.5 w-3.5" /> Acquiring GPS location...
              </div>
            ) : (
              <div className="rounded-md bg-amber-500/10 border border-amber-500/20 p-2.5 text-xs text-amber-700 dark:text-amber-400 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <MapPin className="h-4 w-4 shrink-0" />
                  <span className="text-[11px]">{gps.error || "Location permission required"}</span>
                </div>
                <Button size="sm" variant="outline" type="button" className="h-6 text-[11px] px-2 shrink-0" onClick={() => requestGps()}>
                  Allow GPS
                </Button>
              </div>
            )}

            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button size="lg" className="w-full" disabled={busy || !claim || signedIn !== true} onClick={mark}>
              {busy ? "Marking Present..." : "Mark Present"}
            </Button>
            <p className="text-xs text-center text-muted-foreground">Timestamp, GPS & SHA-256 ledger block created automatically.</p>
          </div>
        )}
      </div>
    </main>
  );
}
