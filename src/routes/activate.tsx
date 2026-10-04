import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { activateStudent } from "@/lib/activate.functions";
import { studentEmail } from "@/lib/student";
import { getDeviceToken } from "@/lib/device";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { KeyRound, User, GraduationCap, Calendar, Hash, Lock } from "lucide-react";

export const Route = createFileRoute("/activate")({
  validateSearch: z.object({
    next: z.string().optional(),
    code: z.string().optional(),
  }),
  head: () => ({
    meta: [
      { title: "Student Activation — NFSU Blockchain Attendance" },
      { name: "description", content: "Activate your NFSU student account with your details and subject activation code." },
      { property: "og:title", content: "Student Activation — NFSU Blockchain Attendance" },
      { property: "og:description", content: "One-time student activation for NFSU Blockchain Attendance." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Activate,
});

const COURSE_OPTIONS = ["Msc Cybersecurity", "Msc DFIS", "M.Tech AIds"] as const;
const SEMESTER_OPTIONS = ["sem1", "sem2", "sem3", "sem4"] as const;

function Activate() {
  const { next, code: urlCode } = Route.useSearch();
  const nav = useNavigate();
  const activate = useServerFn(activateStudent);
  const [fullName, setFullName] = useState("");
  const [stream, setStream] = useState<string>("");
  const [semester, setSemester] = useState<string>("");
  const [enr, setEnr] = useState("");
  const [code, setCode] = useState(urlCode ? urlCode.toUpperCase() : "");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (urlCode) {
      setCode(urlCode.toUpperCase());
    }
  }, [urlCode]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!stream) {
      setErr("Please select your stream/course.");
      return;
    }
    if (!semester) {
      setErr("Please select your semester.");
      return;
    }

    setBusy(true);
    setErr(null);
    try {
      const r = await activate({
        data: {
          name: fullName,
          stream,
          semester,
          enrollment: enr,
          code,
          password: pw,
          deviceToken: getDeviceToken(),
          ua: navigator.userAgent,
        },
      });
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      const { data: signData, error: signInErr } = await supabase.auth.signInWithPassword({
        email: studentEmail(enr),
        password: pw,
      });
      if (signInErr) {
        setErr(signInErr.message);
        return;
      }

      try {
        localStorage.setItem("scanmark_student_profile", JSON.stringify({
          enrollment_no: enr.toUpperCase().trim(),
          name: fullName.trim(),
          course: stream.trim(),
          semester: semester.trim(),
          password: pw,
          email: studentEmail(enr),
        }));
      } catch {}

      // If server needed client-side profile linking due to missing service key / RLS
      if ((r as any).requiresClientLink && signData.user?.id) {
        const uid = signData.user.id;
        const stData = (r as any).studentData;

        // Upsert student record as authenticated user
        const { data: stRec } = await supabase
          .from("students")
          .upsert(
            {
              enrollment_no: stData.enr,
              name: stData.name,
              course: stData.stream,
              semester: stData.semester,
              user_id: uid,
              activated_at: new Date().toISOString(),
            },
            { onConflict: "enrollment_no" }
          )
          .select("id")
          .maybeSingle();

        const stId = stRec?.id;
        if (stId) {
          await supabase.from("student_subjects").upsert({ student_id: stId, subject_code: stData.subjectCode }, { onConflict: "student_id,subject_code" });
          await supabase.from("user_roles").upsert({ user_id: uid, role: "student" }, { onConflict: "user_id,role" });
        }
      }

      if (next && next.startsWith("/")) {
        window.location.assign(next);
        return;
      }
      setDone(true);
    } catch (e: any) {
      setErr(e?.message || "Something went wrong. Check your details and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 shadow-sm">
        <div className="flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2 group">
            <img src="/nfsu-logo.png" alt="NFSU Logo" className="h-8 w-auto object-contain" />
            <span className="font-display text-base font-bold text-foreground">NFSU</span>
          </Link>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
            Student Activation
          </span>
        </div>

        {done ? (
          <div className="mt-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary font-bold text-xl">
              ✓
            </div>
            <h1 className="mt-4 text-2xl font-semibold">Account Activated!</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Your account for <strong className="text-foreground">{fullName}</strong> ({enr}) has been activated on this device.
            </p>
            <Button className="mt-6 w-full" onClick={() => nav({ to: "/" })}>
              Proceed to Check-in
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div>
              <h1 className="text-2xl font-semibold">Activate Account</h1>
              <p className="text-sm text-muted-foreground">
                Enter your details and the Activation Code provided by your teacher or scanned via QR code.
              </p>
            </div>

            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <User className="h-4 w-4 text-muted-foreground" /> Full Name
              </Label>
              <Input
                required
                placeholder="e.g. Rahul Sharma"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="flex items-center gap-1.5">
                  <GraduationCap className="h-4 w-4 text-muted-foreground" /> Course / Stream
                </Label>
                <Select value={stream} onValueChange={setStream}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select Course" />
                  </SelectTrigger>
                  <SelectContent>
                    {COURSE_OPTIONS.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label className="flex items-center gap-1.5">
                  <Calendar className="h-4 w-4 text-muted-foreground" /> Semester
                </Label>
                <Select value={semester} onValueChange={setSemester}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select Sem" />
                  </SelectTrigger>
                  <SelectContent>
                    {SEMESTER_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <Hash className="h-4 w-4 text-muted-foreground" /> Enrollment Number
              </Label>
              <Input
                required
                placeholder="e.g. 0101CS211001"
                maxLength={40}
                value={enr}
                onChange={(e) => setEnr(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <KeyRound className="h-4 w-4 text-muted-foreground" /> Teacher Activation Code
              </Label>
              <Input
                required
                placeholder="e.g. CS101-5TH"
                maxLength={30}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                className="font-mono uppercase tracking-wider font-semibold text-primary"
              />
              <p className="text-xs text-muted-foreground">Scan the teacher's activation QR code or enter code manually.</p>
            </div>

            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <Lock className="h-4 w-4 text-muted-foreground" /> Choose Password
              </Label>
              <Input
                type="password"
                required
                minLength={8}
                placeholder="At least 8 characters"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
              />
            </div>

            {err && <p className="text-sm font-medium text-destructive">{err}</p>}

            <Button className="w-full" disabled={busy}>
              {busy ? "Activating..." : "Activate Account"}
            </Button>
            {next && next.startsWith("/checkin") && (
              <p className="text-center text-xs text-muted-foreground">
                Already registered?{" "}
                <a href={`${next}${next.includes("?") ? "&" : "?"}login=1`} className="font-semibold text-primary underline">Sign in instead</a>
              </p>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
