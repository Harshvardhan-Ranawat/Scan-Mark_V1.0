import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { QrCode, Clock, Download } from "lucide-react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "ScanMark — QR Attendance for Classrooms" },
      { name: "description", content: "Take class attendance with a QR code that refreshes every 7 seconds. Live list and Excel export." },
      { property: "og:title", content: "ScanMark — QR Attendance for Classrooms" },
      { property: "og:description", content: "Dynamic QR attendance with automatic day, date and time stamps." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Home,
});

function Home() {
  const features = [
    { icon: QrCode, t: "Rotating QR", d: "A new code every 7 seconds, so shared photos stop working." },
    { icon: Clock, t: "Auto timestamp", d: "Day, date and exact time recorded on every check-in." },
    { icon: Download, t: "Excel export", d: "Download attendance per subject and class as a CSV file." },
  ];
  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <span className="font-display text-xl font-bold">ScanMark</span>
        <div className="flex gap-2"><Button asChild variant="ghost"><Link to="/activate" search={{}}>Student activation</Link></Button><Button asChild variant="outline"><Link to="/auth">Staff sign in</Link></Button></div>
      </header>
      <section className="mx-auto max-w-5xl px-6 pb-20 pt-16">
        <h1 className="font-display max-w-3xl text-5xl font-bold leading-tight md:text-6xl">
          Attendance in the time it takes to <span className="text-primary">scan</span>.
        </h1>
        <p className="mt-6 max-w-xl text-lg text-muted-foreground">
          Project a live QR code for your subject. Students activate once, then scan and tap Mark present. Every record is hash-chained so it can be verified.
        </p>
        <Button asChild size="lg" className="mt-8"><Link to="/auth">Get started</Link></Button>
        <div className="mt-20 grid gap-6 md:grid-cols-3">
          {features.map((f) => (
            <div key={f.t} className="rounded-xl border bg-card p-6">
              <f.icon className="h-6 w-6 text-primary" />
              <h3 className="mt-4 font-semibold">{f.t}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{f.d}</p>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
