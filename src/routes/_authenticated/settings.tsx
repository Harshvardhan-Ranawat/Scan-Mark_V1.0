import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AppShell, Card, Notice, RequireRole } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useMe } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { setClassCodeActivation, updateSettingsFn } from "@/lib/staff.functions";

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => ({
    meta: [
      { title: "Settings — ScanMark" },
      {
        name: "description",
        content: "GPS enforcement, session defaults, time zone and staff email domains.",
      },
    ],
  }),
  component: () => (
    <AppShell title="Settings">
      <RequireRole roles={["faculty", "dean"]}>
        <SettingsPage />
      </RequireRole>
    </AppShell>
  ),
});

function SettingsPage() {
  const me = useMe();
  const settings = useSettings();
  const qc = useQueryClient();
  const canEdit = me.data?.roles.includes("dean") ?? false;
  const [f, setF] = useState({
    gpsEnabled: false,
    radius: 100,
    timeZone: "Asia/Kolkata",
    defaultMinutes: 60,
    rateLimit: 10,
    staffDomains: "",
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const s = settings.data;
    if (s)
      setF({
        gpsEnabled: s.gps_enabled,
        radius: Number(s.gps_default_radius_m),
        timeZone: s.institution_timezone,
        defaultMinutes: s.default_session_minutes,
        rateLimit: s.checkin_rate_limit_per_minute,
        staffDomains: s.staff_email_domains.join(", "),
      });
  }, [settings.data]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await updateSettingsFn({
      data: {
        ...f,
        staffDomains: f.staffDomains
          .split(/[,\s]+/)
          .map((d) => d.trim())
          .filter(Boolean),
      },
    }).catch((err: unknown) => ({
      ok: false as const,
      message: err instanceof Error ? err.message : String(err),
    }));
    setBusy(false);
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    toast.success("Settings saved");
    qc.invalidateQueries({ queryKey: ["settings"] });
  }

  return (
    <Card>
      {!canEdit && (
        <div className="mb-4">
          <Notice>Only a dean can change these settings.</Notice>
        </div>
      )}
      <form onSubmit={save} className="grid max-w-xl gap-5">
        <fieldset disabled={!canEdit} className="grid gap-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="gps">GPS enforcement</Label>
              <p className="text-xs text-muted-foreground">
                When on, faculty location is required to start a session and students must be within
                the radius. Applies to sessions started after the change.
              </p>
            </div>
            <Switch
              id="gps"
              checked={f.gpsEnabled}
              onCheckedChange={(v) => setF({ ...f, gpsEnabled: v })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="r">Allowed radius around the class (m)</Label>
              <Input
                id="r"
                type="number"
                min={3}
                max={5000}
                step={0.5}
                value={f.radius}
                onChange={(e) => setF({ ...f, radius: Number(e.target.value) })}
              />
              <p className="text-xs text-muted-foreground">
                Diameter {Number.isFinite(f.radius) ? (f.radius * 2).toFixed(1) : "–"} m. Phone GPS
                is often only accurate to 5–20 m indoors, so radii under ~15 m can reject students
                who are in the room.
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="m">Default session length (min)</Label>
              <Input
                id="m"
                type="number"
                min={5}
                max={480}
                value={f.defaultMinutes}
                onChange={(e) => setF({ ...f, defaultMinutes: Number(e.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="tz">Institution time zone</Label>
              <Input
                id="tz"
                value={f.timeZone}
                onChange={(e) => setF({ ...f, timeZone: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rl">Check-in attempts per student per minute</Label>
              <Input
                id="rl"
                type="number"
                min={1}
                max={120}
                value={f.rateLimit}
                onChange={(e) => setF({ ...f, rateLimit: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="d">Allowed staff email domains</Label>
            <Input
              id="d"
              placeholder="e.g. nfsu.ac.in (empty = any confirmed email)"
              value={f.staffDomains}
              onChange={(e) => setF({ ...f, staffDomains: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              Faculty access is granted automatically only to confirmed emails on these domains.
            </p>
          </div>
          {canEdit && (
            <Button className="w-fit" disabled={busy}>
              Save settings
            </Button>
          )}
        </fieldset>
      </form>
      <ActivationPolicy canEdit={canEdit} allowed={!!settings.data?.allow_class_code_activation} />
      <p className="mt-6 text-xs text-muted-foreground">
        Browser location is evidence, not anti-spoofing proof: it requires HTTPS and the user's
        permission, and can be faked by a determined user.
      </p>
    </Card>
  );
}

function ActivationPolicy({ canEdit, allowed }: { canEdit: boolean; allowed: boolean }) {
  const qc = useQueryClient();
  async function toggle(v: boolean) {
    const r = await setClassCodeActivation({ data: { allowed: v } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    toast.success(
      v ? "Class codes can now create accounts" : "Only personal codes can create accounts",
    );
    qc.invalidateQueries({ queryKey: ["settings"] });
  }
  return (
    <div className="mt-8 flex max-w-xl items-start justify-between gap-4 border-t pt-6">
      <div>
        <Label htmlFor="cc">Allow class codes to create student accounts</Label>
        <p className="text-xs text-muted-foreground">
          Off (recommended): students activate only with the personal single-use code from the
          faculty or dean, so nobody can create an extra account for someone else. Class codes still
          let activated students join a subject. A website cannot identify a physical phone, so this
          is the main protection against one phone holding several student accounts.
        </p>
      </div>
      <Switch id="cc" checked={allowed} disabled={!canEdit} onCheckedChange={toggle} />
    </div>
  );
}
