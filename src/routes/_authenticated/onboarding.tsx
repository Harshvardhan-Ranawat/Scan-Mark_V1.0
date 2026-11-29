import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AppShell, Card, Notice } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { homeFor, useMe } from "@/lib/auth";
import { claimDeanWithSetupCode, onboardStaff } from "@/lib/staff.functions";

export const Route = createFileRoute("/_authenticated/onboarding")({
  head: () => ({
    meta: [
      { title: "Account Setup — ScanMark" },
      { name: "description", content: "Finish setting up your ScanMark staff access." },
    ],
  }),
  component: Onboarding,
});

type Result = {
  ok: boolean;
  status?: string;
  role?: string;
  programme?: string;
  message?: string;
};

function Onboarding() {
  const me = useMe();
  const qc = useQueryClient();
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    const m = me.data;
    if (!m || m.roles.length > 0 || result) return;
    const requested =
      m.requestedRole === "dean" || m.requestedRole === "coordinator" ? m.requestedRole : "faculty";
    const programme =
      (["DFIS", "CS", "AIDS"] as const).find((p) => p === m.requestedProgramme) ?? null;
    onboardStaff({ data: { role: requested, programme } })
      .then((r) => {
        setResult(r);
        qc.invalidateQueries({ queryKey: ["me"] });
      })
      .catch((e: unknown) =>
        setResult({
          ok: false,
          message: `Account setup failed: ${e instanceof Error ? e.message : String(e)}`,
        }),
      );
  }, [me.data, result, qc]);

  const roles = me.data?.roles ?? [];
  return (
    <AppShell title="Account setup">
      <div className="max-w-xl space-y-6">
        <Card>
          {roles.length > 0 ? (
            <div className="space-y-3">
              <Notice tone="success">Your access is active: {me.data?.designation}.</Notice>
              <Button asChild>
                <Link to={homeFor(roles)}>Continue</Link>
              </Button>
            </div>
          ) : !result ? (
            <p className="text-sm text-muted-foreground">Setting up your account…</p>
          ) : result.ok && result.status === "pending" ? (
            <Notice tone="warning">
              Your{" "}
              <b>
                {result.role === "coordinator"
                  ? `Programme Coordinator (${result.programme ?? "programme"})`
                  : result.role === "dean"
                    ? "Dean"
                    : "Faculty"}
              </b>{" "}
              account is waiting for the dean&apos;s approval. Sign in again once it has been
              approved.
            </Notice>
          ) : (
            <Notice tone="error">
              {result.message ?? "Your account does not have any access yet."}
            </Notice>
          )}
        </Card>
        {roles.length === 0 && result?.role === "dean" && <DeanSetupCode />}
      </div>
    </AppShell>
  );
}

function DeanSetupCode() {
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const r = await claimDeanWithSetupCode({ data: { code } }).catch((x: unknown) => ({
      ok: false as const,
      message: x instanceof Error ? x.message : String(x),
    }));
    setBusy(false);
    if (!r.ok) {
      setErr(r.message);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["me"] });
    window.location.assign("/dean");
  }
  return (
    <Card title="Have the dean setup code?">
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Enter the institution&apos;s dean setup code to activate dean access now, instead of
          waiting for an existing dean to approve you.
        </p>
        {err && <Notice tone="error">{err}</Notice>}
        <div className="space-y-1">
          <Label htmlFor="dsc">Dean setup code</Label>
          <Input
            id="dsc"
            type="password"
            autoComplete="off"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <Button disabled={busy}>{busy ? "Checking…" : "Activate dean access"}</Button>
      </form>
    </Card>
  );
}
