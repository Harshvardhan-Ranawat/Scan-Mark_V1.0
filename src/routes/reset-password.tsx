import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Set New Password — ScanMark" },
      { name: "description", content: "Choose a new password for your ScanMark account." },
      { property: "og:title", content: "Set New Password — ScanMark" },
      { property: "og:description", content: "Choose a new password for your ScanMark account." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const nav = useNavigate();
  const [ready, setReady] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  // The recovery link carries a one-time token; the Supabase client picks it
  // up from the URL on load and signs the user in for this one password change.
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (!data.session) {
        toast.error("This reset link is invalid or has expired. Please request a new one.");
        nav({ to: "/auth" });
        return;
      }
      setReady(true);
    });
  }, [nav]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      toast.error("The two passwords do not match.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    setDone(true);
    toast.success("Password updated. You are signed in.");
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5 rounded-xl border bg-card p-8">
        <Link to="/" className="font-display text-lg font-bold">ScanMark</Link>
        <h1 className="text-2xl font-semibold">Set a new password</h1>
        {done ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Your password has been changed.</p>
            <Button type="button" className="w-full" onClick={() => nav({ to: "/dashboard" })}>
              Go to dashboard
            </Button>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">Choose a new password for your account.</p>
            {ready && (
              <>
                <div className="space-y-2">
                  <Label>New password</Label>
                  <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Confirm new password</Label>
                  <Input type="password" required minLength={6} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </div>
                <Button className="w-full" disabled={busy}>Update password</Button>
              </>
            )}
          </>
        )}
      </form>
    </main>
  );
}
