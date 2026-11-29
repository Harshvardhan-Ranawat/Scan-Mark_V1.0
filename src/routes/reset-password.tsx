import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/AppShell";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Set New Password — ScanMark" },
      { name: "description", content: "Choose a new password for your ScanMark staff account." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ResetPasswordPage,
});

function linkError(): string | null {
  const params = new URLSearchParams(
    window.location.hash.replace(/^#/, "") || window.location.search,
  );
  const code = params.get("error_code") ?? params.get("error");
  if (!code) return null;
  return code === "otp_expired"
    ? "This reset link has expired. Request a new one from the sign-in page."
    : "This reset link is invalid or was already used. Request a new one from the sign-in page.";
}

function ResetPasswordPage() {
  const [state, setState] = useState<"checking" | "ready" | "invalid" | "done">("checking");
  const [problem, setProblem] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const err = linkError();
    if (err) {
      setProblem(err);
      setState("invalid");
      return;
    }
    // The Supabase client exchanges the recovery token in the URL for a session.
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || (session && event === "SIGNED_IN")) setState("ready");
    });
    const timer = setTimeout(async () => {
      const { data: s } = await supabase.auth.getSession();
      setState((cur) => (cur === "checking" ? (s.session ? "ready" : "invalid") : cur));
      if (!s.session)
        setProblem(
          "This reset link is invalid or has expired. Request a new one from the sign-in page.",
        );
    }, 1500);
    return () => {
      data.subscription.unsubscribe();
      clearTimeout(timer);
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    const { error: ue } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (ue) {
      setError(ue.message);
      return;
    }
    setState("done");
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-4 rounded-xl border bg-card p-6 sm:p-8"
      >
        <Link to="/login" className="font-display text-lg font-bold">
          ScanMark
        </Link>
        <h1 className="text-xl font-semibold">Set a new password</h1>
        {state === "checking" && (
          <p className="text-sm text-muted-foreground">Checking your reset link…</p>
        )}
        {state === "invalid" && (
          <>
            <Notice tone="error">{problem}</Notice>
            <Button asChild className="w-full">
              <Link to="/login" search={{ as: "staff" }}>
                Back to sign in
              </Link>
            </Button>
          </>
        )}
        {state === "done" && (
          <>
            <Notice tone="success">Your password has been changed.</Notice>
            <Button asChild className="w-full">
              <Link to="/">Continue</Link>
            </Button>
          </>
        )}
        {state === "ready" && (
          <>
            {error && <Notice tone="error">{error}</Notice>}
            <div className="space-y-1.5">
              <Label htmlFor="p1">New password</Label>
              <Input
                id="p1"
                type="password"
                required
                minLength={8}
                maxLength={72}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p2">Confirm new password</Label>
              <Input
                id="p2"
                type="password"
                required
                minLength={8}
                maxLength={72}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
            <Button className="w-full" disabled={busy}>
              Update password
            </Button>
          </>
        )}
      </form>
    </main>
  );
}
