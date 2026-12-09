import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ArrowLeft, Copy, Flag, MapPin, Square } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Card, Notice } from "@/components/AppShell";
import { ExportButtons } from "@/components/ExportButtons";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useMe, unwrap } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { formatInZone } from "@/lib/export";
import {
  MAX_CENTRE_ACCURACY_M,
  PROGRAMMES,
  publicAppOrigin,
  QR_PERIOD_SECONDS,
} from "@/lib/config";
import { pickString } from "@/lib/search";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { sessionAction, updateSessionLocationFn } from "@/lib/staff.functions";
import { getBrowserLocation } from "@/lib/geo";
import { lanOrigin } from "@/lib/dev.functions";

export const Route = createFileRoute("/_authenticated/session/$id")({
  validateSearch: (s: Record<string, unknown>) => pickString(s, "course"),
  head: () => ({
    meta: [
      { title: "Live Session — ScanMark" },
      {
        name: "description",
        content: "Rotating attendance QR code with live present and absent lists.",
      },
    ],
  }),
  component: SessionPage,
});

function SessionPage() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  const me = useMe();
  const settings = useSettings();
  const qc = useQueryClient();
  const tz = settings.data?.institution_timezone ?? "Asia/Kolkata";

  const [presentSort, setPresentSort] = useState<"recent" | "enrollment">("recent");
  const [courseFilter, setCourseFilter] = useState<string>(search.course ?? "all");

  useEffect(() => {
    setCourseFilter(search.course ?? "all");
  }, [search.course]);

  const session = useQuery({
    queryKey: ["session", id],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("sessions")
          .select(
            "id, status, started_at, expires_at, finalized_at, finalized_reason, gps_required, gps_radius_m, teacher_id, subject_id, subjects(name, code, course, courses, semester), classrooms(name)",
          )
          .eq("id", id)
          .maybeSingle(),
      ),
  });
  const present = useQuery({
    queryKey: ["session-present", id],
    queryFn: async () => unwrap(await supabase.rpc("session_present", { _session_id: id })),
  });
  const absent = useQuery({
    queryKey: ["session-absent", id],
    queryFn: async () => unwrap(await supabase.rpc("session_absentees", { _session_id: id })),
  });
  const flags = useQuery({
    queryKey: ["session-flags", id],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("device_flags")
          .select("id, kind, reason, created_at, student_id")
          .eq("session_id", id)
          .order("created_at", { ascending: false }),
      ),
  });

  useRealtimeInvalidate(
    `session-${id}`,
    [
      { table: "attendance", event: "INSERT", filter: `session_id=eq.${id}` },
      { table: "sessions", event: "UPDATE", filter: `id=eq.${id}` },
    ],
    [
      ["session", id],
      ["session-present", id],
      ["session-absent", id],
      ["session-flags", id],
    ],
  );

  const onQrClosed = useCallback(
    () => qc.invalidateQueries({ queryKey: ["session", id] }),
    [qc, id],
  );
  const s = session.data;
  const roles = me.data?.roles ?? [];
  const isOwner = !!s && s.teacher_id === me.data?.userId;
  const sub = s?.subjects as
    | { name: string; code: string; course: string; courses?: string[]; semester: string }
    | null
    | undefined;

  const courseOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of sub?.courses?.length ? sub.courses : sub?.course ? [sub.course] : []) {
      if (c) set.add(c);
    }
    for (const p of present.data ?? []) {
      if (p.student_course) set.add(p.student_course);
    }
    for (const a of absent.data ?? []) {
      if (a.course) set.add(a.course);
    }
    const ordered: string[] = [];
    for (const p of PROGRAMMES) {
      if (set.has(p.name)) {
        ordered.push(p.name);
        set.delete(p.name);
      }
    }
    return [...ordered, ...[...set].sort((a, b) => a.localeCompare(b))];
  }, [sub?.courses, sub?.course, present.data, absent.data]);

  const effectiveCourseFilter =
    courseFilter === "all" || courseOptions.includes(courseFilter) ? courseFilter : "all";

  const filteredPresent = useMemo(() => {
    const base =
      effectiveCourseFilter === "all"
        ? (present.data ?? [])
        : (present.data ?? []).filter((r) => r.student_course === effectiveCourseFilter);
    if (presentSort !== "enrollment") return base;
    return [...base].sort((a, b) =>
      (a.enrollment_no ?? "").localeCompare(b.enrollment_no ?? "", undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    );
  }, [present.data, effectiveCourseFilter, presentSort]);

  const filteredAbsent = useMemo(
    () =>
      effectiveCourseFilter === "all"
        ? (absent.data ?? [])
        : (absent.data ?? []).filter((a) => a.course === effectiveCourseFilter),
    [absent.data, effectiveCourseFilter],
  );

  async function act(action: "end" | "approve") {
    const r = await sessionAction({ data: { sessionId: id, action } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    toast.success({ end: "Session finalised", approve: "Session approved" }[action]);
    qc.invalidateQueries({ queryKey: ["session", id] });
  }

  if (session.isLoading)
    return (
      <AppShell>
        <p className="text-sm text-muted-foreground">Loading…</p>
      </AppShell>
    );
  if (!s)
    return (
      <AppShell>
        <Notice tone="error">Session not found or not visible to you.</Notice>
      </AppShell>
    );

  const studentNames = new Map([
    ...(present.data ?? []).map((p) => [p.student_id, p.student_name] as const),
    ...(absent.data ?? []).map((a) => [a.student_id, a.name] as const),
  ]);

  return (
    <AppShell>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm">
          <Link to="/">
            <ArrowLeft className="mr-1 h-4 w-4" />
            Back
          </Link>
        </Button>
        <div className="flex flex-wrap gap-2">
          <ExportButtons
            sessionId={id}
            baseName={`${sub?.code ?? "session"}-${s.started_at.slice(0, 10)}`}
            courses={courseOptions}
          />
          {s.status === "open" && isOwner && (
            <Button variant="destructive" size="sm" onClick={() => act("end")}>
              <Square className="mr-1 h-4 w-4" />
              End session
            </Button>
          )}
          {s.status === "finalized" && roles.includes("dean") && (
            <Button size="sm" onClick={() => act("approve")}>
              Approve
            </Button>
          )}
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <Card>
          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-3">
              <h1 className="font-display text-2xl font-bold sm:text-3xl">{sub?.name}</h1>
              <StatusBadge status={s.status} />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {sub?.code}
              {sub?.course ? ` · ${sub.course} (Sem ${sub.semester})` : ""} · started{" "}
              {formatInZone(s.started_at, tz)} ·{" "}
              {s.status === "open"
                ? `ends ${formatInZone(s.expires_at, tz)}`
                : `closed ${s.finalized_at ? formatInZone(s.finalized_at, tz) : ""}${s.finalized_reason === "expired" ? " (time expired)" : ""}`}{" "}
              ({tz})
            </p>
            {s.gps_required && (
              <p className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                <MapPin className="h-3.5 w-3.5" />
                Location enforced within {s.gps_radius_m} m
                {(s.classrooms as { name: string } | null)?.name
                  ? ` of ${(s.classrooms as { name: string }).name}`
                  : " of the teacher's device"}
              </p>
            )}
            {s.gps_required && s.status === "open" && isOwner && (
              <SetClassLocation sessionId={id} />
            )}
            {s.status === "open" && isOwner ? (
              <LiveQr sessionId={id} onClosed={onQrClosed} />
            ) : s.status === "open" ? (
              <p className="mt-10 text-muted-foreground">
                Only the session's teacher can display the QR code.
              </p>
            ) : (
              <p className="mt-10 text-muted-foreground">
                This session has ended. Attendance below is final and unchanged by approval steps.
              </p>
            )}
          </div>
        </Card>
        <div className="space-y-6">
          {courseOptions.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by course">
              <Button
                type="button"
                size="sm"
                variant={effectiveCourseFilter === "all" ? "default" : "outline"}
                onClick={() => setCourseFilter("all")}
              >
                All ({present.data?.length ?? 0})
              </Button>
              {courseOptions.map((c) => {
                const count = (present.data ?? []).filter((r) => r.student_course === c).length;
                return (
                  <Button
                    key={c}
                    type="button"
                    size="sm"
                    variant={effectiveCourseFilter === c ? "default" : "outline"}
                    onClick={() => setCourseFilter(c)}
                  >
                    {c} ({count})
                  </Button>
                );
              })}
            </div>
          )}
          <Card
            title={
              <span>
                Present{" "}
                <span className="ml-2 font-display text-2xl text-primary">
                  {filteredPresent.length}
                </span>
              </span>
            }
            actions={
              filteredPresent.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => setPresentSort((m) => (m === "recent" ? "enrollment" : "recent"))}
                >
                  Sort: {presentSort === "recent" ? "Latest" : "Enrollment"}
                </Button>
              )
            }
          >
            <ul className="max-h-[420px] divide-y overflow-y-auto">
              {filteredPresent.map((r) => (
                <li key={r.id} className="py-2">
                  <div className="flex justify-between gap-2 text-sm">
                    <span className="font-medium">
                      {r.student_name}
                      {effectiveCourseFilter === "all" &&
                        courseOptions.length > 1 &&
                        r.student_course && (
                          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                            · {r.student_course}
                          </span>
                        )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatInZone(r.marked_at!, tz).slice(11)}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
                    <span className="font-mono">{r.enrollment_no}</span>
                    <span className="font-mono">
                      #{r.ledger_index} · {r.record_hash?.slice(0, 10)}
                      {r.gps_lat !== null && r.gps_lng !== null
                        ? ` · ${Number(r.gps_lat).toFixed(4)}, ${Number(r.gps_lng).toFixed(4)}`
                        : ""}
                    </span>
                  </div>
                </li>
              ))}
              {filteredPresent.length === 0 && (
                <li className="py-6 text-sm text-muted-foreground">Waiting for students…</li>
              )}
            </ul>
          </Card>
          <Card
            title={
              <span>
                Absent{" "}
                <span className="ml-2 font-display text-xl text-muted-foreground">
                  {filteredAbsent.length}
                </span>
              </span>
            }
          >
            <ul className="max-h-[300px] divide-y overflow-y-auto">
              {filteredAbsent.map((a) => (
                <li key={a.student_id} className="py-2 text-sm">
                  <div className="font-medium">
                    {a.name}
                    {effectiveCourseFilter === "all" && courseOptions.length > 1 && a.course && (
                      <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                        · {a.course}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">{a.enrollment_no}</div>
                </li>
              ))}
              {filteredAbsent.length === 0 && (
                <li className="py-4 text-sm text-muted-foreground">
                  {filteredPresent.length
                    ? "Everyone on the roster is present."
                    : "No students on this session's roster."}
                </li>
              )}
            </ul>
          </Card>
          {(flags.data?.length ?? 0) > 0 && (
            <Card title="Flags">
              <ul className="divide-y text-sm">
                {flags.data!.map((f) => (
                  <li key={f.id} className="py-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      <Flag className="h-3.5 w-3.5 text-destructive" />
                      {studentNames.get(f.student_id) ?? "Student"}
                    </div>
                    <div className="text-xs text-muted-foreground">{f.reason}</div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </AppShell>
  );
}

/** Server-timed QR: the server returns the token and the seconds left in its 7 s window. */
function LiveQr({ sessionId, onClosed }: { sessionId: string; onClosed: () => unknown }) {
  const [token, setToken] = useState<string | null>(null);
  const [left, setLeft] = useState(QR_PERIOD_SECONDS);
  const [error, setError] = useState<string | null>(null);
  const deadline = useRef(0);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const fetchToken = async () => {
      const { data, error: e } = await supabase.rpc("qr_state", { _session_id: sessionId });
      if (stop) return;
      const r = data?.[0];
      if (e || !r) {
        setError(e?.message ?? "Could not load the QR code; retrying…");
        timer = setTimeout(fetchToken, 1000);
        return;
      }
      setError(null);
      if (r.status !== "open" || !r.token) {
        setToken(null);
        onClosed();
        return;
      }
      setToken(r.token);
      const secs = Number(r.seconds_left);
      deadline.current = performance.now() + secs * 1000;
      timer = setTimeout(fetchToken, secs * 1000 + 60);
    };
    fetchToken();
    const tick = setInterval(
      () => setLeft(Math.max(0, Math.ceil((deadline.current - performance.now()) / 1000))),
      200,
    );
    return () => {
      stop = true;
      clearTimeout(timer);
      clearInterval(tick);
    };
  }, [sessionId, onClosed]);

  const origin = useQrOrigin();
  const url = token ? `${origin}/checkin?s=${sessionId}&t=${token}` : "";
  return (
    <>
      <div className="mt-6 rounded-2xl bg-white p-4 ring-1 ring-border">
        {url ? (
          <QRCodeSVG value={url} size={320} level="M" className="h-auto w-[min(320px,70vw)]" />
        ) : (
          <div className="h-[320px] w-[min(320px,70vw)]" />
        )}
      </div>
      <div className="mt-5 w-full max-w-sm">
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-primary transition-all duration-200"
            style={{ width: `${(left / QR_PERIOD_SECONDS) * 100}%` }}
          />
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          New code in {left}s · students scan with their phone camera
        </p>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Phones open: {origin}</p>
      {error && (
        <div className="mt-3">
          <Notice tone="warning">{error}</Notice>
        </div>
      )}
      <Button
        size="sm"
        variant="outline"
        className="mt-3"
        disabled={!url}
        onClick={() => {
          navigator.clipboard.writeText(url);
          toast.success("Link copied (valid for one QR window)");
        }}
      >
        <Copy className="mr-1 h-4 w-4" />
        Copy current link
      </Button>
    </>
  );
}

/**
 * Origin used in QR links: VITE_PUBLIC_APP_ORIGIN if set; otherwise the current address,
 * except that on localhost the laptop's LAN IP is used so phones on the same Wi-Fi can open it.
 */
function useQrOrigin() {
  const [origin, setOrigin] = useState(publicAppOrigin());
  useEffect(() => {
    const configured = import.meta.env["VITE_PUBLIC_APP_ORIGIN"];
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
    if (configured || !local) return;
    lanOrigin()
      .then((r) => {
        if (r.origin) setOrigin(r.origin);
      })
      .catch(() => {});
  }, []);
  return origin;
}

/**
 * Re-captures the class centre from the device in hand (use the teacher's phone, inside the
 * classroom). The server refuses imprecise fixes such as IP-based laptop locations.
 */
function SetClassLocation({ sessionId }: { sessionId: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  async function capture() {
    setBusy(true);
    setMsg(null);
    try {
      const loc = await getBrowserLocation();
      if (!loc.ok) {
        setMsg({ tone: "error", text: loc.message });
        return;
      }
      if (loc.accuracy === null || loc.accuracy > MAX_CENTRE_ACCURACY_M) {
        setMsg({
          tone: "error",
          text: `This device's location is too imprecise (${loc.accuracy === null ? "unknown" : `±${Math.round(loc.accuracy)} m`}). Use your phone with GPS on, inside the classroom.`,
        });
        return;
      }
      const r = await updateSessionLocationFn({
        data: { sessionId, lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy },
      });
      if (!r.ok) {
        setMsg({ tone: "error", text: r.message });
        return;
      }
      setMsg({ tone: "success", text: `Class location updated (accuracy ±${r.accuracy} m).` });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 w-full max-w-sm space-y-2">
      <Button size="sm" variant="outline" onClick={capture} disabled={busy}>
        <MapPin className="mr-1 h-4 w-4" />
        {busy ? "Getting location…" : "Set class location from this device"}
      </Button>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
    </div>
  );
}
