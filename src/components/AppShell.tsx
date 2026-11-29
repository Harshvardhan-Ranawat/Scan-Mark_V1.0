import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { signOut, useMe, type AppRole } from "@/lib/auth";

const NAV: { to: string; label: string; roles: AppRole[] }[] = [
  { to: "/student", label: "My attendance", roles: ["student"] },
  { to: "/dashboard", label: "Dashboard", roles: ["faculty", "coordinator"] },
  { to: "/dean", label: "Dean", roles: ["dean"] },
  { to: "/ledger", label: "Ledger", roles: ["student", "faculty", "coordinator", "dean"] },
  { to: "/verify", label: "Verify", roles: ["student", "faculty", "coordinator", "dean"] },
  { to: "/settings", label: "Settings", roles: ["faculty", "coordinator", "dean"] },
];

export function AppShell({ children, title }: { children: ReactNode; title?: ReactNode }) {
  const me = useMe();
  const loc = useLocation();
  const roles = me.data?.roles ?? [];
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card/60">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2">
            <img src="/nfsu-logo.png" alt="" className="h-8 w-auto" />
            <span className="font-display text-lg font-bold">ScanMark</span>
          </Link>
          <nav className="flex flex-1 flex-wrap gap-1 text-sm">
            {NAV.filter((n) => n.roles.some((r) => roles.includes(r))).map((n) => (
              <Link
                key={n.to}
                to={n.to}
                className={`rounded-md px-2.5 py-1.5 hover:bg-accent ${loc.pathname.startsWith(n.to) ? "bg-accent font-medium" : "text-muted-foreground"}`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          {me.data && (
            <div className="flex items-center gap-3">
              <div className="text-right leading-tight">
                <div className="text-sm font-medium">{me.data.displayName}</div>
                <div className="text-xs text-muted-foreground">{me.data.designation}</div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={signOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {title && <h1 className="mb-5 font-display text-2xl font-bold">{title}</h1>}
        {children}
      </main>
    </div>
  );
}

export function Card({
  title,
  children,
  actions,
}: {
  title?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="rounded-xl border bg-card p-5">
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-lg font-semibold">{title}</h2>}
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Notice({
  tone = "info",
  children,
}: {
  tone?: "info" | "error" | "success" | "warning";
  children: ReactNode;
}) {
  const cls = {
    info: "border-border bg-muted/50",
    error: "border-destructive/40 bg-destructive/10 text-destructive",
    success: "border-primary/40 bg-primary/10",
    warning: "border-amber-500/40 bg-amber-500/10",
  }[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`rounded-lg border px-4 py-3 text-sm ${cls}`}
    >
      {children}
    </div>
  );
}

export function RequireRole({ roles, children }: { roles: AppRole[]; children: ReactNode }) {
  const me = useMe();
  if (me.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!me.data || !roles.some((r) => me.data!.roles.includes(r))) {
    return <Notice tone="error">You do not have access to this page.</Notice>;
  }
  return <>{children}</>;
}
