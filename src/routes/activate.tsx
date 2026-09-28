import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { activateStudent } from "@/lib/activate.functions";
import { studentEmail } from "@/lib/student";
import { getDeviceToken } from "@/lib/device";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/activate")({
  validateSearch: z.object({ next: z.string().optional() }),
  head: () => ({
    meta: [
      { title: "Activate Student Account — ScanMark" },
      { name: "description", content: "Activate your student account once with your enrollment number and activation code." },
      { property: "og:title", content: "Activate Student Account — ScanMark" },
      { property: "og:description", content: "One-time student activation for ScanMark attendance." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Activate,
});

function Activate() {
  const { next } = Route.useSearch();
  const nav = useNavigate();
  const activate = useServerFn(activateStudent);
  const [enr, setEnr] = useState("");
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await activate({ data: { enrollment: enr, code, password: pw, deviceToken: getDeviceToken(), ua: navigator.userAgent } });
      if (!r.ok) { setErr(r.error); return; }
      const { error } = await supabase.auth.signInWithPassword({ email: studentEmail(enr), password: pw });
      if (error) { setErr(error.message); return; }
      if (next && next.startsWith("/")) { window.location.assign(next); return; }
      setDone(true);
    } catch { setErr("Something went wrong. Check your details and try again."); }
    finally { setBusy(false); }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8">
        <Link to="/" className="font-display text-lg font-bold">ScanMark</Link>
        {done ? (
          <div className="mt-6">
            <h1 className="text-2xl font-semibold">You're all set</h1>
            <p className="mt-2 text-sm text-muted-foreground">Your account is active on this device. Scan your class QR code to mark attendance.</p>
            <Button className="mt-6 w-full" onClick={() => nav({ to: "/" })}>Done</Button>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-4">
            <h1 className="text-2xl font-semibold">Activate your account</h1>
            <p className="text-sm text-muted-foreground">Do this once. Your coordinator gives you the activation code.</p>
            <div className="space-y-2"><Label>Enrollment number</Label><Input required maxLength={40} value={enr} onChange={(e) => setEnr(e.target.value)} /></div>
            <div className="space-y-2"><Label>Activation code</Label><Input required maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <div className="space-y-2"><Label>Choose a password</Label><Input type="password" required minLength={8} value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button className="w-full" disabled={busy}>Activate</Button>
          </form>
        )}
      </div>
    </main>
  );
}
