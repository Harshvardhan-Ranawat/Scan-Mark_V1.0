import { pickString } from "@/lib/search";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/AppShell";
import { type AppRole } from "@/lib/auth";
import { getDeviceToken } from "@/lib/device";
import { publicAppOrigin } from "@/lib/config";
import { safeReturnPath } from "@/lib/validation";
import { deviceHint, resetStudentPassword, studentSignIn } from "@/lib/student.functions";
import {
  claimDeanWithSetupCode,
  coordinatorProgrammeStatus,
  onboardStaff,
} from "@/lib/staff.functions";
import { PROGRAMMES, type ProgrammeCode } from "@/lib/config";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type StaffRole = "faculty" | "coordinator" | "dean";

export const Route = createFileRoute("/login")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Sign in — NFSU Attendance" },
      { name: "description", content: "Sign in to ScanMark as a student, faculty member or dean." },
    ],
  }),
  validateSearch: (
    s: Record<string, unknown>,
  ): { redirect?: string; as?: "staff" | "student" | "faculty" | "dean" } => ({
    ...pickString(s, "redirect"),
    ...(["staff", "student", "faculty", "dean"].includes(s["as"] as string)
      ? { as: s["as"] as "staff" | "student" | "faculty" | "dean" }
      : {}),
  }),
  component: LoginPage,
});

type Mode = "student" | "student-reset" | "staff" | "staff-signup" | "staff-forgot";

const ROLE_LABEL: Record<StaffRole, string> = {
  faculty: "Faculty",
  coordinator: "Programme Coordinator",
  dean: "Dean",
};
const SHORT_LABEL: Record<StaffRole, string> = {
  faculty: "Faculty",
  coordinator: "Coordinator",
  dean: "Dean",
};

function LoginPage() {
  const search = Route.useSearch();
  const [mode, setMode] = useState<Mode>(
    search.as && search.as !== "student" ? "staff" : "student",
  );
  const [staffRole, setStaffRole] = useState<StaffRole>(search.as === "dean" ? "dean" : "faculty");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [enrollment, setEnrollment] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [fullName, setFullName] = useState("");
  const [code, setCode] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [programme, setProgramme] = useState<ProgrammeCode | "">("");
  const [needDeanCode, setNeedDeanCode] = useState(false);

  useEffect(() => {
    deviceHint({ data: { deviceToken: getDeviceToken() } })
      .then((r) => {
        if (r.enrollment) setEnrollment((e) => e || r.enrollment!);
      })
      .catch(() => {});
  }, []);

  async function myRoles(): Promise<AppRole[]> {
    const { data } = await supabase.auth.getUser();
    const { data: rows } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", data.user!.id);
    return (rows ?? []).map((r) => r.role as AppRole);
  }

  /** Staff sign-in lands only on the section the account is approved for. */
  async function enterStaff() {
    const roles = await myRoles();
    if (roles.includes("student")) {
      await supabase.auth.signOut();
      setError("This is a student account. Use the Student tab.");
      return;
    }
    if (roles.length === 0) {
      // Not approved yet (or a dean who still has to enter the setup code).
      window.location.assign("/onboarding");
      return;
    }
    if (staffRole === "coordinator") {
      await enterAsCoordinator(roles);
      return;
    }
    if (!roles.includes(staffRole) && staffRole === "dean") {
      // Signed-in staff without dean access may unlock it with the dean setup code.
      setNeedDeanCode(true);
      setInfo(
        "This account does not have Dean access yet. Enter the dean setup code to activate it.",
      );
      return;
    }
    if (!roles.includes(staffRole)) {
      const has = roles.includes("dean")
        ? "Dean"
        : roles.includes("coordinator")
          ? "Coordinator"
          : "Faculty";
      await supabase.auth.signOut();
      setError(
        `This account does not have ${ROLE_LABEL[staffRole]} access. Sign in with "${has} login".`,
      );
      return;
    }
    const home = staffRole === "dean" ? "/dean" : "/dashboard";
    window.location.assign(safeReturnPath(search.redirect, home));
  }

  /** Coordinator sign-in: the account must coordinate exactly the chosen programme. */
  async function enterAsCoordinator(roles: AppRole[]) {
    const chosen = PROGRAMMES.find((p) => p.code === programme)!;
    if (roles.includes("coordinator")) {
      const { data } = await supabase
        .from("coordinator_assignments")
        .select("programme_code")
        .maybeSingle();
      if (data?.programme_code !== chosen.code) {
        const mine = PROGRAMMES.find((p) => p.code === data?.programme_code);
        await supabase.auth.signOut();
        setError(
          `This account is the programme coordinator for ${mine?.name ?? "another programme"}, not ${chosen.name}.`,
        );
        return;
      }
      window.location.assign(safeReturnPath(search.redirect, "/dashboard"));
      return;
    }
    // Not a coordinator yet: refuse an assigned programme, otherwise send the request to the dean.
    const st = await coordinatorProgrammeStatus({ data: { programme: chosen.code } });
    if (!st.available) {
      await supabase.auth.signOut();
      setError(st.message ?? `Programme coordinator for ${chosen.name} is already assigned.`);
      return;
    }
    const r = await onboardStaff({ data: { role: "coordinator", programme: chosen.code } });
    if (!r.ok) {
      await supabase.auth.signOut();
      setError(r.message ?? "Could not request coordinator access.");
      return;
    }
    if (r.status === "granted") {
      window.location.assign("/dashboard");
      return;
    }
    window.location.assign("/onboarding");
  }

  function switchMode(m: Mode) {
    setMode(m);
    setError(null);
    setInfo(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      if (needDeanCode) {
        const r = await claimDeanWithSetupCode({ data: { code: setupCode.trim() } });
        if (!r.ok) {
          setError(r.message);
          return;
        }
        window.location.assign("/dean");
        return;
      }
      if (mode === "student") {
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
        window.location.assign(safeReturnPath(search.redirect, "/student"));
      } else if (mode === "student-reset") {
        if (password !== password2) {
          setError("The two passwords do not match.");
          return;
        }
        const r = await resetStudentPassword({ data: { enrollment, code, password } });
        if (!r.ok) {
          setError(r.message);
          return;
        }
        setInfo("Password changed. Sign in with your new password.");
        setPassword("");
        setPassword2("");
        setCode("");
        setMode("student");
      } else if (mode === "staff") {
        if (staffRole === "coordinator" && !programme) {
          setError("Choose your programme.");
          return;
        }
        const { error: se } = await supabase.auth.signInWithPassword({ email, password });
        if (se) {
          setError(
            se.message === "Email not confirmed"
              ? "Confirm your email first — check your inbox for the link."
              : "Email or password is incorrect.",
          );
          return;
        }
        await enterStaff();
      } else if (mode === "staff-signup") {
        if (password !== password2) {
          setError("The two passwords do not match.");
          return;
        }
        if (fullName.trim().length < 2) {
          setError("Enter your full name.");
          return;
        }
        if (staffRole === "coordinator") {
          if (!programme) {
            setError("Choose your programme.");
            return;
          }
          const st = await coordinatorProgrammeStatus({ data: { programme } });
          if (!st.available) {
            setError(st.message ?? "This programme already has a coordinator.");
            return;
          }
        }
        const { data, error: se } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${publicAppOrigin()}/login?as=${staffRole}`,
            // A request only; access is granted by a dean (or the dean setup code).
            data: {
              full_name: fullName.trim(),
              requested_role: staffRole,
              ...(staffRole === "coordinator" ? { requested_programme: programme } : {}),
            },
          },
        });
        if (se) {
          setError(se.message);
          return;
        }
        if (data.session) {
          if (staffRole === "dean" && setupCode.trim()) {
            const r = await claimDeanWithSetupCode({ data: { code: setupCode.trim() } });
            if (!r.ok) {
              setError(r.message);
              return;
            }
            window.location.assign("/dean");
            return;
          }
          window.location.assign("/onboarding");
          return;
        }
        setInfo(
          staffRole === "dean"
            ? "Open the confirmation link in your email, then sign in here with Dean login. You can enter the dean setup code after signing in."
            : "Open the confirmation link in your email, then sign in here. The dean must approve your faculty account.",
        );
        setMode("staff");
      } else if (mode === "staff-forgot") {
        await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${publicAppOrigin()}/reset-password`,
        });
        setInfo("If an account exists for that email, a password reset link has been sent.");
        setMode("staff");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const isStudent = mode === "student" || mode === "student-reset";
  const title = {
    student: "Student sign in",
    "student-reset": "Reset student password",
    staff: `${ROLE_LABEL[staffRole]} sign in`,
    "staff-signup": `Create ${ROLE_LABEL[staffRole].toLowerCase()} account`,
    "staff-forgot": "Reset staff password",
  }[mode];

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <form
        onSubmit={submit}
        className="w-full max-w-md space-y-4 rounded-2xl border bg-card p-6 shadow-sm sm:p-8"
      >
        <div className="flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
            <img src="/nfsu-logo.png" alt="NFSU" className="h-9 w-auto" />
            <span className="font-display text-lg font-bold">NFSU</span>
          </Link>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
            {isStudent ? "Student Sign In" : "Staff Sign In"}
          </span>
        </div>
        {!isStudent && mode !== "staff-forgot" && (
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Staff role">
            {(["faculty", "coordinator", "dean"] as const).map((r) => (
              <Button
                key={r}
                type="button"
                size="sm"
                role="radio"
                aria-checked={staffRole === r}
                variant={staffRole === r ? "default" : "outline"}
                onClick={() => {
                  setStaffRole(r);
                  setError(null);
                }}
              >
                {SHORT_LABEL[r]}
              </Button>
            ))}
          </div>
        )}
        <h1 className="text-xl font-semibold">{title}</h1>
        {error && <Notice tone="error">{error}</Notice>}
        {info && <Notice tone="success">{info}</Notice>}

        {isStudent && (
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
        )}
        {mode === "student-reset" && (
          <>
            <p className="text-sm text-muted-foreground">
              Your faculty or the dean gives you a one-time reset code.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="rc">Reset code</Label>
              <Input id="rc" required value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
          </>
        )}
        {mode === "staff-signup" && (
          <div className="space-y-1.5">
            <Label htmlFor="fn">Full name</Label>
            <Input
              id="fn"
              required
              minLength={2}
              maxLength={100}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>
        )}
        {staffRole === "coordinator" &&
          (mode === "staff" || mode === "staff-signup") &&
          !needDeanCode && (
            <div className="space-y-1.5">
              <Label htmlFor="programme">Course / Stream</Label>
              <Select value={programme} onValueChange={(v) => setProgramme(v as ProgrammeCode)}>
                <SelectTrigger id="programme" className="w-full">
                  <SelectValue placeholder="Select your programme" />
                </SelectTrigger>
                <SelectContent>
                  {PROGRAMMES.map((p) => (
                    <SelectItem key={p.code} value={p.code}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        {!isStudent && !needDeanCode && (
          <div className="space-y-1.5">
            <Label htmlFor="em">Email</Label>
            <Input
              id="em"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        )}
        {mode !== "staff-forgot" && !needDeanCode && (
          <div className="space-y-1.5">
            <Label htmlFor="pw">{mode === "student-reset" ? "New password" : "Password"}</Label>
            <Input
              id="pw"
              type="password"
              required
              minLength={mode === "student" || mode === "staff" ? 1 : 8}
              maxLength={72}
              autoComplete={
                mode === "student" || mode === "staff" ? "current-password" : "new-password"
              }
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        )}
        {(mode === "staff-signup" || mode === "student-reset") && (
          <div className="space-y-1.5">
            <Label htmlFor="pw2">Confirm password</Label>
            <Input
              id="pw2"
              type="password"
              required
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
              value={password2}
              onChange={(e) => setPassword2(e.target.value)}
            />
          </div>
        )}
        {needDeanCode && (
          <div className="space-y-1.5">
            <Label htmlFor="setup2">Dean setup code</Label>
            <Input
              id="setup2"
              type="password"
              autoComplete="off"
              required
              value={setupCode}
              onChange={(e) => setSetupCode(e.target.value)}
            />
          </div>
        )}
        {!needDeanCode && mode === "staff-signup" && staffRole === "dean" && (
          <div className="space-y-1.5">
            <Label htmlFor="setup">Dean setup code (optional)</Label>
            <Input
              id="setup"
              type="password"
              autoComplete="off"
              value={setupCode}
              onChange={(e) => setSetupCode(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              With the institution&apos;s dean setup code, dean access is granted immediately.
              Without it, an existing dean must approve your request.
            </p>
          </div>
        )}
        {mode === "staff-signup" && staffRole === "faculty" && (
          <p className="text-xs text-muted-foreground">
            Faculty accounts are activated after the dean approves them.
          </p>
        )}

        <Button className="w-full" disabled={busy}>
          {busy
            ? "Please wait…"
            : needDeanCode
              ? "Activate dean access"
              : {
                  student: "Sign in",
                  "student-reset": "Set new password",
                  staff: `Sign in as ${ROLE_LABEL[staffRole]}`,
                  "staff-signup": "Create account",
                  "staff-forgot": "Send reset link",
                }[mode]}
        </Button>

        <div className="space-y-1 text-center text-sm">
          {mode === "student" && (
            <>
              <button
                type="button"
                className="block w-full text-muted-foreground hover:text-foreground"
                onClick={() => switchMode("student-reset")}
              >
                Forgot password?
              </button>
              <Link
                to="/activate"
                search={search.redirect ? { return: search.redirect } : {}}
                className="block text-primary hover:underline"
              >
                Not activated yet? Activate your account
              </Link>
            </>
          )}
          {mode === "staff" && (
            <>
              <button
                type="button"
                className="block w-full text-muted-foreground hover:text-foreground"
                onClick={() => switchMode("staff-forgot")}
              >
                Forgot password?
              </button>
              <button
                type="button"
                className="block w-full text-muted-foreground hover:text-foreground"
                onClick={() => switchMode("staff-signup")}
              >
                No {ROLE_LABEL[staffRole].toLowerCase()} account? Create one
              </button>
            </>
          )}
          {(mode === "student-reset" || mode === "staff-signup" || mode === "staff-forgot") && (
            <button
              type="button"
              className="block w-full text-muted-foreground hover:text-foreground"
              onClick={() => switchMode(mode === "student-reset" ? "student" : "staff")}
            >
              Back to sign in
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
