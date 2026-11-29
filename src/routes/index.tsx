import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2, Link2, Lock, QrCode, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { homeFor, type AppRole } from "@/lib/auth";

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "NFSU — Blockchain Based Attendance System" },
      {
        name: "description",
        content:
          "National Forensic Sciences University — SHA-256 hash-chained QR attendance with device binding.",
      },
    ],
  }),
  // Signed-in users go straight to their own dashboard.
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    const { data: rows } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", data.session.user.id);
    throw redirect({ to: homeFor((rows ?? []).map((r) => r.role as AppRole)) });
  },
  component: Home,
});

const HIGHLIGHTS = [
  { icon: ShieldCheck, title: "Immutable Ledger", desc: "SHA-256 hash-chained records" },
  { icon: QrCode, title: "Dynamic Verification", desc: "7-second auto-rotating QR codes" },
  { icon: Lock, title: "Secure Check-In", desc: "Cryptographic device token verification" },
];

function Home() {
  return (
    <main className="flex min-h-screen flex-col justify-between bg-gradient-to-b from-background via-background/95 to-secondary/30">
      <header className="mx-auto flex w-full max-w-6xl items-center border-b border-border/40 px-6 py-6 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <img src="/nfsu-logo.png" alt="NFSU Logo" className="h-12 w-auto object-contain" />
          <div className="flex flex-col">
            <span className="font-display text-lg font-bold tracking-tight text-foreground">
              NFSU
            </span>
            <span className="text-xs font-medium text-muted-foreground">
              National Forensic Sciences University
            </span>
          </div>
        </div>
      </header>

      <section className="mx-auto my-auto max-w-4xl px-6 py-16 text-center">
        <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-4 py-1.5 text-xs font-semibold text-primary shadow-sm">
          <Link2 className="h-3.5 w-3.5 animate-pulse" />
          <span>NFSU Cryptographic Ledger</span>
        </div>

        <div className="mb-6 flex justify-center">
          <div className="relative">
            <div className="absolute -inset-1 rounded-full bg-primary/20 blur-xl"></div>
            <img
              src="/nfsu-logo.png"
              alt="NFSU Seal"
              className="relative h-28 w-auto object-contain drop-shadow-md"
            />
          </div>
        </div>

        <h1 className="font-display text-4xl font-extrabold tracking-tight text-foreground sm:text-5xl md:text-6xl">
          Blockchain Based <br />
          <span className="bg-gradient-to-r from-primary via-emerald-500 to-teal-600 bg-clip-text text-transparent">
            Attendance System
          </span>
        </h1>

        <p className="mx-auto mt-4 max-w-xl text-base font-medium text-muted-foreground sm:text-lg">
          National Forensic Sciences University
        </p>

        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Button asChild size="lg" className="w-full px-8 font-semibold shadow-md sm:w-auto">
            <Link to="/login" search={{ as: "staff" }}>
              Staff Sign In
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="w-full px-8 sm:w-auto">
            <Link to="/activate">Student Activation</Link>
          </Button>
        </div>
        <p className="mt-4 text-sm text-muted-foreground">
          Already activated?{" "}
          <Link
            to="/login"
            search={{ as: "student" }}
            className="font-medium text-primary hover:underline"
          >
            Student sign in
          </Link>
        </p>

        <div className="mt-16 grid gap-4 sm:grid-cols-3">
          {HIGHLIGHTS.map((item) => (
            <div
              key={item.title}
              className="flex flex-col items-center rounded-xl border border-border/50 bg-card/60 p-5 shadow-xs backdrop-blur-sm transition-all hover:border-primary/30"
            >
              <div className="mb-3 rounded-lg bg-primary/10 p-2.5 text-primary">
                <item.icon className="h-5 w-5" />
              </div>
              <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
              <p className="mt-1 text-xs text-muted-foreground">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="mx-auto w-full max-w-6xl border-t border-border/30 px-6 py-6 text-center text-xs text-muted-foreground">
        <div className="flex flex-col items-center justify-between gap-2 sm:flex-row">
          <span>National Forensic Sciences University &copy; {new Date().getFullYear()}</span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
            SHA-256 Hash-Chained Ledger
          </span>
        </div>
      </footer>
    </main>
  );
}
