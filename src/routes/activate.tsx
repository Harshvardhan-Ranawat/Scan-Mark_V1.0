import { pickString } from "@/lib/search";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { CalendarDays, GraduationCap, Hash, KeyRound, Lock, User } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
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
import { Notice } from "@/components/AppShell";
import { getDeviceToken } from "@/lib/device";
import { COURSES, SEMESTERS } from "@/lib/config";
import { safeReturnPath } from "@/lib/validation";
import { activateStudent, studentSignIn } from "@/lib/student.functions";

export const Route = createFileRoute("/activate")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Activate Account — NFSU Attendance" },
      {
        name: "description",
        content:
          "Activate your NFSU attendance account with your enrollment number and activation code.",
      },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) => pickString(s, "return"),
  component: ActivatePage,
});

function FieldLabel({
  htmlFor,
  icon: Icon,
  children,
}: {
  htmlFor: string;
  icon: typeof User;
  children: React.ReactNode;
}) {
  return (
    <Label htmlFor={htmlFor} className="flex items-center gap-2 text-sm font-medium">
      <Icon className="h-4 w-4 text-muted-foreground" />
      {children}
    </Label>
  );
}

function ActivatePage() {
  const search = Route.useSearch();
  const returnTo = safeReturnPath(search.return, "/student");
  const [f, setF] = useState({
    name: "",
    course: "",
    semester: "",
    enrollment: "",
    code: "",
    password: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!f.course || !f.semester) {
      setError("Select your course and semester.");
      return;
    }
    setBusy(true);
    try {
      const r = await activateStudent({
        data: {
          name: f.name,
          course: f.course,
          semester: f.semester,
          enrollment: f.enrollment,
          code: f.code,
          password: f.password,
          deviceToken: getDeviceToken(),
        },
      });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const s = await studentSignIn({ data: { enrollment: f.enrollment, password: f.password } });
      if (!s.ok) {
        setError(`Your account is activated, but signing in failed: ${s.message}`);
        return;
      }
      const { error: se } = await supabase.auth.setSession({
        access_token: s.access_token,
        refresh_token: s.refresh_token,
      });
      if (se) {
        setError(se.message);
        return;
      }
      window.location.assign(returnTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Activation failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <form
        onSubmit={submit}
        className="w-full max-w-md space-y-5 rounded-2xl border bg-card p-6 shadow-sm sm:p-8"
      >
        <div className="flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
            <img src="/nfsu-logo.png" alt="NFSU" className="h-9 w-auto" />
            <span className="font-display text-lg font-bold">NFSU</span>
          </Link>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
            Student Activation
          </span>
        </div>

        <div>
          <h1 className="font-display text-2xl font-bold">Activate Account</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Enter your details and the Activation Code provided by your teacher. Do this on your own
            phone — this browser becomes your approved device for attendance.
          </p>
        </div>

        {error && <Notice tone="error">{error}</Notice>}

        <div className="space-y-1.5">
          <FieldLabel htmlFor="name" icon={User}>
            Full Name
          </FieldLabel>
          <Input
            id="name"
            required
            minLength={2}
            maxLength={100}
            autoComplete="name"
            placeholder="e.g. Rahul Sharma"
            value={f.name}
            onChange={set("name")}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="course" icon={GraduationCap}>
              Course / Stream
            </FieldLabel>
            <Select value={f.course} onValueChange={(v) => setF({ ...f, course: v })}>
              <SelectTrigger id="course" className="w-full">
                <SelectValue placeholder="Select Course" />
              </SelectTrigger>
              <SelectContent>
                {COURSES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <FieldLabel htmlFor="semester" icon={CalendarDays}>
              Semester
            </FieldLabel>
            <Select value={f.semester} onValueChange={(v) => setF({ ...f, semester: v })}>
              <SelectTrigger id="semester" className="w-full">
                <SelectValue placeholder="Select Sem" />
              </SelectTrigger>
              <SelectContent>
                {SEMESTERS.map((s) => (
                  <SelectItem key={s} value={s}>
                    Semester {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="enrollment" icon={Hash}>
            Enrollment Number
          </FieldLabel>
          <Input
            id="enrollment"
            required
            maxLength={40}
            autoComplete="username"
            autoCapitalize="characters"
            placeholder="e.g. 2026CS001"
            value={f.enrollment}
            onChange={set("enrollment")}
          />
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="code" icon={KeyRound}>
            Teacher Activation Code
          </FieldLabel>
          <Input
            id="code"
            required
            maxLength={20}
            autoCapitalize="characters"
            autoComplete="one-time-code"
            placeholder="E.G. K7MPQ-2XHRT"
            className="font-mono uppercase tracking-wider"
            value={f.code}
            onChange={set("code")}
          />
          <p className="text-xs text-muted-foreground">
            Enter the personal activation code your teacher gave you.
          </p>
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="password" icon={Lock}>
            Choose Password
          </FieldLabel>
          <Input
            id="password"
            type="password"
            required
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            placeholder="At least 8 characters"
            value={f.password}
            onChange={set("password")}
          />
        </div>

        <Button className="h-11 w-full text-base" disabled={busy}>
          {busy ? "Activating…" : "Activate Account"}
        </Button>

        <p className="text-center text-sm">
          <Link
            to="/login"
            search={search.return ? { redirect: search.return, as: "student" } : { as: "student" }}
            className="text-muted-foreground hover:text-foreground"
          >
            Already activated? Sign in
          </Link>
        </p>
      </form>
    </main>
  );
}
