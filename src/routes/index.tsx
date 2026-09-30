import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Link2, QrCode, ArrowRight, Lock, CheckCircle2 } from "lucide-react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "NFSU — Blockchain Based Attendance System" },
      { name: "description", content: "National Forensic Sciences University — SHA-256 Hash-Chained Blockchain QR Attendance System." },
      { property: "og:title", content: "NFSU — Blockchain Based Attendance System" },
      { property: "og:description", content: "National Forensic Sciences University official blockchain attendance system." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Home,
});

function Home() {
  const highlights = [
    { icon: ShieldCheck, title: "Immutable Ledger", desc: "SHA-256 hash-chained records" },
    { icon: QrCode, title: "Dynamic Verification", desc: "7-second auto-rotating QR codes" },
    { icon: Lock, title: "Secure Check-In", desc: "Cryptographic device token verification" },
  ];

  return (
    <main className="min-h-screen bg-gradient-to-b from-background via-background/95 to-secondary/30 flex flex-col justify-between">
      {/* Navigation Header */}
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-6 border-b border-border/40 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <img src="/nfsu-logo.png" alt="NFSU Logo" className="h-12 w-auto object-contain" />
          <div className="flex flex-col">
            <span className="font-display text-lg font-bold tracking-tight text-foreground">NFSU</span>
            <span className="text-xs text-muted-foreground font-medium">National Forensic Sciences University</span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
            <Link to="/activate" search={{}}>Student Activation</Link>
          </Button>
          <Button asChild variant="default" size="sm" className="shadow-sm">
            <Link to="/auth">
              Staff Sign In
              <ArrowRight className="ml-1.5 h-4 w-4" />
            </Link>
          </Button>
        </div>
      </header>

      {/* Hero Section */}
      <section className="mx-auto max-w-4xl px-6 py-16 text-center my-auto">
        <div className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-4 py-1.5 text-xs font-semibold text-primary mb-8 shadow-sm">
          <Link2 className="h-3.5 w-3.5 animate-pulse" />
          <span>NFSU Cryptographic Ledger</span>
        </div>

        <div className="mb-6 flex justify-center">
          <div className="relative">
            <div className="absolute -inset-1 rounded-full bg-primary/20 blur-xl"></div>
            <img src="/nfsu-logo.png" alt="NFSU Seal" className="relative h-28 w-auto object-contain drop-shadow-md" />
          </div>
        </div>

        <h1 className="font-display text-4xl font-extrabold tracking-tight sm:text-5xl md:text-6xl text-foreground">
          Blockchain Based <br />
          <span className="bg-gradient-to-r from-primary via-emerald-500 to-teal-600 bg-clip-text text-transparent">
            Attendance System
          </span>
        </h1>

        <p className="mt-4 text-base sm:text-lg text-muted-foreground font-medium max-w-xl mx-auto">
          National Forensic Sciences University
        </p>

        <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
          <Button asChild size="lg" className="w-full sm:w-auto px-8 font-semibold shadow-md">
            <Link to="/auth">
              Staff Sign In
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="w-full sm:w-auto px-8">
            <Link to="/activate" search={{}}>Student Activation</Link>
          </Button>
        </div>

        {/* Minimal Feature Cards */}
        <div className="mt-16 grid gap-4 sm:grid-cols-3">
          {highlights.map((item) => (
            <div
              key={item.title}
              className="flex flex-col items-center p-5 rounded-xl border border-border/50 bg-card/60 backdrop-blur-sm shadow-xs transition-all hover:border-primary/30"
            >
              <div className="p-2.5 rounded-lg bg-primary/10 text-primary mb-3">
                <item.icon className="h-5 w-5" />
              </div>
              <h3 className="font-semibold text-sm text-foreground">{item.title}</h3>
              <p className="text-xs text-muted-foreground mt-1">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Footer */}
      <footer className="mx-auto w-full max-w-6xl px-6 py-6 text-center text-xs text-muted-foreground border-t border-border/30">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>National Forensic Sciences University &copy; {new Date().getFullYear()}</span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
            SHA-256 Hash-Chained Blockchain Ledger
          </span>
        </div>
      </footer>
    </main>
  );
}

