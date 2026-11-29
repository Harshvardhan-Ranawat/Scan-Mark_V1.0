import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Card, Notice, RequireRole } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useMe, unwrap } from "@/lib/auth";
import { getDeviceHash, getDeviceToken } from "@/lib/device";
import { formatInZone } from "@/lib/export";
import { LOW_ATTENDANCE_THRESHOLD } from "@/lib/config";
import { requestDeviceChange } from "@/lib/student.functions";
import { JoinSubject } from "@/components/JoinSubject";

export const Route = createFileRoute("/_authenticated/student")({
  head: () => ({
    meta: [
      { title: "My Attendance — ScanMark" },
      {
        name: "description",
        content: "Your subjects, attendance percentages, history and device status.",
      },
    ],
  }),
  component: () => (
    <AppShell title="My attendance">
      <RequireRole roles={["student"]}>
        <StudentHome />
      </RequireRole>
    </AppShell>
  ),
});

type Stats = {
  completed_sessions: number;
  attended_sessions: number;
  percent: number | null;
  live_sessions: number;
  live_present: number;
};

function StudentHome() {
  const me = useMe();
  const qc = useQueryClient();
  const tz = useQuery({
    queryKey: ["settings-tz"],
    queryFn: async () =>
      (await supabase.from("app_settings").select("institution_timezone").single()).data
        ?.institution_timezone ?? "Asia/Kolkata",
  });
  const subjects = useQuery({
    queryKey: ["my-subject-stats"],
    queryFn: async () =>
      unwrap(await supabase.rpc("my_subject_stats")) as {
        subject_id: string;
        subject_name: string;
        subject_code: string;
        stats: Stats;
      }[],
  });
  const history = useQuery({
    queryKey: ["my-history"],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("effective_attendance")
          .select("id, subject_id, marked_at, record_hash, ledger_index, effective_status, gps_lat")
          .order("marked_at", { ascending: false })
          .limit(200),
      ),
  });
  const device = useQuery({
    queryKey: ["my-device"],
    queryFn: async () =>
      (await supabase.rpc("my_student_context", { _device_hash: await getDeviceHash() })).data as {
        device_status: string;
        last_request: { status: string; created_at: string; decided_at: string | null } | null;
      } | null,
  });
  const st = me.data?.student;
  const names = new Map(
    (subjects.data ?? []).map((s) => [s.subject_id, `${s.subject_name} (${s.subject_code})`]),
  );
  const zone = tz.data ?? "Asia/Kolkata";

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <div className="space-y-6">
        <Card title="Subjects">
          {subjects.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <ul className="divide-y">
              {subjects.data?.map((s) => {
                const low = s.stats.percent !== null && s.stats.percent < LOW_ATTENDANCE_THRESHOLD;
                return (
                  <li
                    key={s.subject_id}
                    className="flex flex-wrap items-center justify-between gap-2 py-3"
                  >
                    <div>
                      <div className="font-medium">{s.subject_name}</div>
                      <div className="text-xs text-muted-foreground">
                        {s.subject_code} · {s.stats.attended_sessions}/{s.stats.completed_sessions}{" "}
                        completed sessions
                        {s.stats.live_sessions > 0 &&
                          ` · live session: ${s.stats.live_present ? "present" : "not marked"}`}
                      </div>
                    </div>
                    <div className={`text-right ${low ? "text-destructive" : ""}`}>
                      <div className="font-display text-2xl font-bold">
                        {s.stats.percent === null ? "N/A" : `${s.stats.percent}%`}
                      </div>
                      {low && (
                        <div className="inline-flex items-center gap-1 text-xs">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Below {LOW_ATTENDANCE_THRESHOLD}%
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
              {subjects.data?.length === 0 && (
                <li className="py-4 text-sm text-muted-foreground">
                  You are not enrolled in any subject yet.
                </li>
              )}
            </ul>
          )}
        </Card>
        <Card title="History">
          <ul className="divide-y text-sm">
            {history.data?.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <div className="font-medium">{names.get(h.subject_id ?? "") ?? "Subject"}</div>
                  <div className="text-xs text-muted-foreground">
                    {formatInZone(h.marked_at!, zone)} ({zone}) · block #{h.ledger_index} ·{" "}
                    {h.gps_lat !== null ? "location captured" : "no location"}
                  </div>
                </div>
                <Button asChild size="sm" variant="outline">
                  <Link to="/verify" search={{ hash: h.record_hash! }}>
                    <ShieldCheck className="mr-1 h-4 w-4" />
                    Verify
                  </Link>
                </Button>
              </li>
            ))}
            {history.data?.length === 0 && (
              <li className="py-4 text-muted-foreground">No attendance recorded yet.</li>
            )}
          </ul>
        </Card>
      </div>
      <div className="space-y-6">
        <Card title="Profile">
          {st && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Name</dt>
              <dd className="font-medium">{st.name}</dd>
              <dt className="text-muted-foreground">Enrollment</dt>
              <dd className="font-mono">{st.enrollment_no}</dd>
              <dt className="text-muted-foreground">Course</dt>
              <dd>{st.course ?? "—"}</dd>
              <dt className="text-muted-foreground">Semester</dt>
              <dd>{st.semester ?? "—"}</dd>
            </dl>
          )}
        </Card>
        <DeviceCard
          status={device.data?.device_status}
          last={device.data?.last_request ?? null}
          zone={zone}
          onChange={() => qc.invalidateQueries({ queryKey: ["my-device"] })}
        />
        <Card title="Join a subject">
          <JoinSubject onDone={() => qc.invalidateQueries({ queryKey: ["my-subject-stats"] })} />
        </Card>
      </div>
    </div>
  );
}

function DeviceCard({
  status,
  last,
  zone,
  onChange,
}: {
  status: string | undefined;
  last: { status: string; created_at: string } | null;
  zone: string;
  onChange: () => void;
}) {
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const label: Record<string, string> = {
    approved: "This browser is your approved device.",
    pending: "A device change from this browser is waiting for approval.",
    pending_other_device: "A device change from another browser is waiting for approval.",
    other_device_approved:
      "Another browser is your approved device. This one cannot mark attendance.",
    none: "You have no approved device. Request a device change.",
  };
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const r = await requestDeviceChange({ data: { deviceToken: getDeviceToken(), reason } });
    if (!r.ok) {
      setMsg({ tone: "error", text: r.message });
      return;
    }
    setMsg({ tone: "success", text: "Request sent for approval by your faculty or the dean." });
    setOpen(false);
    onChange();
  }
  const canRequest = status === "other_device_approved" || status === "none";
  return (
    <Card title="Device">
      <p className={`text-sm ${status === "approved" ? "text-primary" : "text-amber-700"}`}>
        {status ? label[status] : "Checking…"}
      </p>
      {last && (
        <p className="mt-1 text-xs text-muted-foreground">
          Last request: {last.status} ({formatInZone(last.created_at, zone)})
        </p>
      )}
      {msg && (
        <div className="mt-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
      {canRequest && !open && (
        <Button className="mt-3" size="sm" variant="outline" onClick={() => setOpen(true)}>
          Use this browser instead
        </Button>
      )}
      {open && (
        <form onSubmit={submit} className="mt-3 space-y-2">
          <p className="text-xs text-muted-foreground">
            Requesting disables your current device immediately until your faculty or the dean
            decides.
          </p>
          <Textarea
            required
            minLength={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason for the change"
          />
          <Button size="sm">Submit request</Button>
        </form>
      )}
    </Card>
  );
}
