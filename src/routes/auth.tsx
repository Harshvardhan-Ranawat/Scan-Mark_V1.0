import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Staff Sign In — NFSU Blockchain Attendance" },
      { name: "description", content: "Sign in or create a staff account to run NFSU Blockchain Attendance sessions." },
      { property: "og:title", content: "Staff Sign In — NFSU Blockchain Attendance" },
      { property: "og:description", content: "Sign in to run NFSU Blockchain Attendance sessions." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

const RESET_ORIGIN = "https://build-your-dreams-139.lovable.app";

function AuthPage() {
  const nav = useNavigate();
  const [mode, setMode] = useState<"in" | "up" | "forgot">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState<"faculty" | "coordinator" | "dean">("faculty");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (mode === "in") {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      setBusy(false);
      if (error) { toast.error(error.message); return; }
      nav({ to: "/dashboard" });
    } else if (mode === "forgot") {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${RESET_ORIGIN}/reset-password`,
      });
      setBusy(false);
      if (error) { toast.error(error.message); return; }
      toast.success(`Reset link sent to ${email}. Check your inbox.`);
      setMode("in");
    } else {
      const { data, error } = await supabase.auth.signUp({
        email, password, options: { emailRedirectTo: `${RESET_ORIGIN}/dashboard`, data: { requested_role: role, full_name: fullName.trim() } },
      });
      setBusy(false);
      if (error) { toast.error(error.message); return; }
      if (data.session) { nav({ to: "/dashboard" }); return; }
      toast.success("Check your email to confirm your account.");
      setMode("in");
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-background px-4 py-8">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5 rounded-xl border bg-card p-8 shadow-sm">
        <Link to="/" className="flex items-center gap-2.5 mb-2 group">
          <img src="/nfsu-logo.png" alt="NFSU Logo" className="h-9 w-auto object-contain" />
          <div className="flex flex-col">
            <span className="font-display text-base font-bold leading-tight">NFSU</span>
            <span className="text-[10px] text-muted-foreground font-medium">Blockchain Attendance</span>
          </div>
        </Link>
        <h1 className="text-2xl font-semibold">
          {mode === "in" ? "Staff sign in" : mode === "up" ? "Create staff account" : "Reset password"}
        </h1>
        {mode === "forgot" && (
          <p className="text-sm text-muted-foreground">
            Enter the email you registered with and we'll send you a link to set a new password.
          </p>
        )}
        {mode === "up" && (
          <div className="space-y-2"><Label>Full name</Label><Input required minLength={2} maxLength={100} value={fullName} onChange={(e) => setFullName(e.target.value)} /></div>
        )}
        <div className="space-y-2"><Label>Email</Label><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        {mode !== "forgot" && (
          <div className="space-y-2"><Label>Password</Label><Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        )}
        {mode === "up" && (
          <div className="space-y-2">
            <Label>I am a</Label>
            <div className="grid grid-cols-3 gap-2">
              {([["faculty", "Faculty"], ["coordinator", "Coordinator"], ["dean", "Dean"]] as const).map(([v, l]) => (
                <Button key={v} type="button" size="sm" variant={role === v ? "default" : "outline"} onClick={() => setRole(v)}>{l}</Button>
              ))}
            </div>
            {role !== "faculty" && <p className="text-xs text-muted-foreground">Coordinator and dean accounts need the dean's approval before they open.</p>}
          </div>
        )}
        <Button className="w-full" disabled={busy}>
          {mode === "in" ? "Sign in" : mode === "up" ? "Sign up" : "Send reset link"}
        </Button>
        {mode === "in" && (
          <button type="button" className="w-full text-sm text-muted-foreground hover:text-foreground" onClick={() => setMode("forgot")}>
            Forgot password?
          </button>
        )}
        {mode !== "in" && (
          <button type="button" className="w-full text-sm text-muted-foreground hover:text-foreground" onClick={() => setMode("in")}>
            Back to sign in
          </button>
        )}
        {mode === "in" && (
          <button type="button" className="w-full text-sm text-muted-foreground hover:text-foreground" onClick={() => setMode("up")}>
            No account? Sign up
          </button>
        )}
      </form>
    </main>
  );
}
