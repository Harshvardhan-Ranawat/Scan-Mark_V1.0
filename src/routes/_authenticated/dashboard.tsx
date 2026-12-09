import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, KeyRound, Play, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Card, Notice, RequireRole } from "@/components/AppShell";
import { ExportButtons } from "@/components/ExportButtons";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useMe, unwrap } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { formatInZone } from "@/lib/export";
import { getBrowserLocation } from "@/lib/geo";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { issueSubjectCode, revokeSubjectCode, startSessionFn } from "@/lib/staff.functions";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DeviceRequestsPanel } from "@/components/staff/DeviceRequestsPanel";
import { FlagsPanel } from "@/components/staff/FlagsPanel";
import { StudentsPanel } from "@/components/staff/StudentsPanel";
import { ClassroomsPanel } from "@/components/staff/ClassroomsPanel";
import { useClassrooms } from "@/lib/classrooms";
import { pickString } from "@/lib/search";
import { MAX_CENTRE_ACCURACY_M, PROGRAMMES } from "@/lib/config";

export const Route = createFileRoute("/_authenticated/dashboard")({
  validateSearch: (s: Record<string, unknown>) =>
    pickString(s, "tab", (v) =>
      ["sessions", "students", "classrooms", "devices", "flags"].includes(v),
    ),
  head: () => ({
    meta: [
      { title: "Faculty Dashboard — ScanMark" },
      {
        name: "description",
        content: "Your subjects, class codes, sessions, students and their device requests.",
      },
    ],
  }),
  component: () => (
    <AppShell title={<DashboardTitle />}>
      <RequireRole roles={["faculty"]}>
        <FacultyTabs />
      </RequireRole>
    </AppShell>
  ),
});

function DashboardTitle() {
  const me = useMe();
  const p = me.data?.roles.includes("coordinator") ? me.data.programme : null;
  return <>{p ? `Programme coordinator — ${p.name}` : "Faculty dashboard"}</>;
}

function FacultyTabs() {
  const { tab } = Route.useSearch();
  const me = useMe();
  // Student registration is the programme coordinator's job only.
  const isCoordinator = !!me.data?.roles.includes("coordinator") && !!me.data?.programme;
  return (
    <Tabs
      defaultValue={
        (tab === "students" || tab === "classrooms") && !isCoordinator
          ? "sessions"
          : (tab ?? "sessions")
      }
    >
      <TabsList className="mb-4 flex-wrap">
        <TabsTrigger value="sessions">Subjects & sessions</TabsTrigger>
        {isCoordinator && (
          <TabsTrigger value="students">Students ({me.data!.programme!.name})</TabsTrigger>
        )}
        {isCoordinator && <TabsTrigger value="classrooms">Classrooms</TabsTrigger>}
        <TabsTrigger value="devices">Device requests</TabsTrigger>
        <TabsTrigger value="flags">Flags</TabsTrigger>
      </TabsList>
      <TabsContent value="sessions">
        <FacultyDashboard />
      </TabsContent>
      {isCoordinator && (
        <TabsContent value="students">
          <StudentsPanel canRegister />
        </TabsContent>
      )}
      {isCoordinator && (
        <TabsContent value="classrooms">
          <ClassroomsPanel />
        </TabsContent>
      )}
      <TabsContent value="devices">
        <DeviceRequestsPanel />
      </TabsContent>
      <TabsContent value="flags">
        <FlagsPanel />
      </TabsContent>
    </Tabs>
  );
}

type Subject = {
  id: string;
  name: string;
  code: string;
  course: string;
  courses: string[];
  semester: string;
};

function subjectCoursesOf(s: Pick<Subject, "course" | "courses">): string[] {
  return s.courses?.length ? s.courses : s.course ? [s.course] : [];
}

function FacultyDashboard() {
  const me = useMe();
  const settings = useSettings();
  const qc = useQueryClient();
  const uid = me.data?.userId;

  useEffect(() => {
    supabase
      .rpc("finalize_expired_sessions")
      .then(() => qc.invalidateQueries({ queryKey: ["session-summaries"] }));
  }, [qc]);

  const [courseFilter, setCourseFilter] = useState<string>("all");

  const subjects = useQuery({
    queryKey: ["my-subjects", uid],
    enabled: !!uid,
    queryFn: async () =>
      unwrap(
        await supabase
          .from("subjects")
          .select("id, name, code, course, courses, semester")
          .eq("teacher_id", uid!)
          .order("course")
          .order("semester")
          .order("name")
          .order("code"),
      ) as Subject[],
  });
  const sessions = useQuery({
    queryKey: ["session-summaries"],
    queryFn: async () => unwrap(await supabase.rpc("session_summaries", {})),
  });
  useRealtimeInvalidate(
    "faculty-dashboard",
    [
      { table: "sessions", filter: `teacher_id=eq.${uid}` },
      { table: "attendance", event: "INSERT", filter: `teacher_id=eq.${uid}` },
    ],
    [["session-summaries"]],
    !!uid,
  );

  const tz = settings.data?.institution_timezone ?? "Asia/Kolkata";
  const allSubjects = useMemo(() => {
    const cmp = (a: string, b: string) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    return [...(subjects.data ?? [])].sort(
      (a, b) =>
        cmp(a.course, b.course) ||
        cmp(a.semester, b.semester) ||
        cmp(a.name, b.name) ||
        cmp(a.code, b.code),
    );
  }, [subjects.data]);
  const courseOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sub of allSubjects) {
      for (const c of subjectCoursesOf(sub)) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const ordered: { name: string; count: number }[] = [];
    for (const p of PROGRAMMES) {
      const count = counts.get(p.name);
      if (count) {
        ordered.push({ name: p.name, count });
        counts.delete(p.name);
      }
    }
    for (const [name, count] of [...counts.entries()].sort((a, b) =>
      a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: "base" }),
    )) {
      ordered.push({ name, count });
    }
    return ordered;
  }, [allSubjects]);
  const effectiveCourseFilter =
    courseFilter === "all" || courseOptions.some((c) => c.name === courseFilter)
      ? courseFilter
      : "all";
  const visibleSubjects = useMemo(
    () =>
      effectiveCourseFilter === "all"
        ? allSubjects
        : allSubjects.filter((s) => subjectCoursesOf(s).includes(effectiveCourseFilter)),
    [allSubjects, effectiveCourseFilter],
  );
  const subjectById = useMemo(() => new Map(allSubjects.map((s) => [s.id, s])), [allSubjects]);
  const mine = (sessions.data ?? []).filter(
    (s) =>
      s.teacher_id === uid &&
      (effectiveCourseFilter === "all" ||
        subjectCoursesOf(subjectById.get(s.subject_id) ?? { course: "", courses: [] }).includes(
          effectiveCourseFilter,
        )),
  );

  return (
    <div className="space-y-6">
      {settings.data?.gps_enabled && (
        <Notice tone="info">
          GPS enforcement is on (students must be within {settings.data.gps_default_radius_m} m):
          choose the classroom next to <b>Start</b>. Rooms are saved in the Classrooms tab by the
          programme coordinator or dean.
        </Notice>
      )}
      {courseOptions.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by course">
          <Button
            type="button"
            size="sm"
            variant={effectiveCourseFilter === "all" ? "default" : "outline"}
            onClick={() => setCourseFilter("all")}
          >
            All courses ({allSubjects.length})
          </Button>
          {courseOptions.map((c) => (
            <Button
              key={c.name}
              type="button"
              size="sm"
              variant={effectiveCourseFilter === c.name ? "default" : "outline"}
              onClick={() => setCourseFilter(c.name)}
            >
              {c.name} ({c.count})
            </Button>
          ))}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="My subjects">
          <ul className="divide-y">
            {visibleSubjects.map((s) => (
              <SubjectRow
                key={s.id}
                s={s}
                defaultMinutes={settings.data?.default_session_minutes ?? 60}
                gps={!!settings.data?.gps_enabled}
                tz={tz}
                openSessionId={mine.find((m) => m.subject_id === s.id && m.status === "open")?.id}
              />
            ))}
            {visibleSubjects.length === 0 && (
              <li className="py-4 text-sm text-muted-foreground">
                Create your first subject below.
              </li>
            )}
          </ul>
          <NewSubject
            teacherId={uid}
            onCreated={() => qc.invalidateQueries({ queryKey: ["my-subjects"] })}
          />
        </Card>
        <Card title="Recent sessions">
          <ul className="divide-y text-sm">
            {mine.slice(0, 30).map((s) => {
              const subMeta = subjectById.get(s.subject_id);
              const courses = subMeta ? subjectCoursesOf(subMeta) : [];
              const displayCourses =
                effectiveCourseFilter === "all" ? courses : [effectiveCourseFilter];
              return (
                <li key={s.id} className="space-y-2 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <Link
                        to="/session/$id"
                        params={{ id: s.id }}
                        className="font-medium hover:underline"
                      >
                        {s.subject_name}{" "}
                        <span className="text-muted-foreground">
                          ({s.subject_code}
                          {courses.length ? ` · ${courses.join(", ")}` : ""})
                        </span>
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {formatInZone(s.started_at, tz)}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="tabular-nums">
                        {s.present_count}/{s.roster_count}
                      </span>
                      <StatusBadge status={s.status} />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {courses.length > 1 && (
                      <div className="flex flex-wrap gap-1">
                        {courses.map((c) => (
                          <Button
                            key={c}
                            size="sm"
                            variant="secondary"
                            className="h-7 px-2 text-xs"
                            asChild
                          >
                            <Link to="/session/$id" params={{ id: s.id }} search={{ course: c }}>
                              View {c}
                            </Link>
                          </Button>
                        ))}
                      </div>
                    )}
                    <ExportButtons
                      sessionId={s.id}
                      baseName={`${s.subject_code}-${s.started_at.slice(0, 10)}`}
                      courses={displayCourses}
                      compact
                    />
                  </div>
                </li>
              );
            })}
            {mine.length === 0 && <li className="py-4 text-muted-foreground">No sessions yet.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function SubjectRow({
  s,
  defaultMinutes,
  gps,
  tz,
  openSessionId,
}: {
  s: Subject;
  defaultMinutes: number;
  gps: boolean;
  tz: string;
  openSessionId: string | undefined;
}) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [minutes, setMinutes] = useState(defaultMinutes);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [shownCode, setShownCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [showCodes, setShowCodes] = useState(false);
  const codes = useQuery({
    queryKey: ["subject-codes", s.id],
    enabled: showCodes,
    queryFn: async () =>
      unwrap(
        await supabase
          .from("subject_activation_codes")
          .select("id, expires_at, revoked_at, created_at")
          .eq("subject_id", s.id)
          .order("created_at", { ascending: false }),
      ),
  });

  useEffect(() => setMinutes(defaultMinutes), [defaultMinutes]);

  // GPS centre: a saved classroom (works from a laptop) or this device's own location.
  const rooms = useClassrooms(gps);
  const roomKey = `scanmark_room_${s.id}`;
  const [room, setRoom] = useState<string>(() => {
    try {
      return localStorage.getItem(roomKey) ?? "";
    } catch {
      return "";
    }
  });
  const roomValid = room === "device" || !!rooms.data?.some((r) => r.id === room);
  // With exactly one saved classroom there is nothing to choose.
  useEffect(() => {
    if (gps && !roomValid && rooms.data?.length === 1) setRoom(rooms.data[0]!.id);
  }, [gps, roomValid, rooms.data]);

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      let location = null;
      let classroomId: string | null = null;
      if (gps && room !== "device") {
        if (!roomValid) {
          setErr(
            rooms.data?.length
              ? "Choose the classroom in the dropdown next to Start (or “This phone's location”)."
              : "No classrooms are saved yet. Ask the programme coordinator or dean to add this room in the Classrooms tab, or choose “This phone's location” and start from your phone.",
          );
          return;
        }
        classroomId = room;
      } else if (gps) {
        const loc = await getBrowserLocation();
        if (!loc.ok) {
          setErr(loc.message);
          return;
        }
        if (loc.accuracy === null || loc.accuracy > MAX_CENTRE_ACCURACY_M) {
          setErr(
            `This device's location is too imprecise (${loc.accuracy === null ? "unknown accuracy" : `±${Math.round(loc.accuracy)} m`}). ` +
              "Laptops usually guess location from the internet connection. Start the session from your phone with GPS / precise location on, inside the classroom.",
          );
          return;
        }
        location = { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy };
      }
      try {
        localStorage.setItem(roomKey, room);
      } catch {
        // storage unavailable: the choice is just not remembered
      }
      const r = await startSessionFn({ data: { subjectId: s.id, minutes, location, classroomId } });
      if (!r.ok) {
        setErr(r.message);
        return;
      }
      qc.invalidateQueries({ queryKey: ["session-summaries"] });
      nav({ to: "/session/$id", params: { id: r.sessionId } });
    } finally {
      setBusy(false);
    }
  }

  async function newCode() {
    const r = await issueSubjectCode({ data: { subjectId: s.id, hours: 168 } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    setShownCode({ code: r.code, expires_at: r.expires_at });
    qc.invalidateQueries({ queryKey: ["subject-codes", s.id] });
  }

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium">{s.name}</div>
          <div className="text-xs text-muted-foreground">
            {s.code} · {s.course} · Sem {s.semester}
          </div>
        </div>
        {openSessionId ? (
          <Button size="sm" asChild>
            <Link to="/session/$id" params={{ id: openSessionId }}>
              Open live session
            </Link>
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {gps && (
              <select
                aria-label="Classroom"
                className="h-8 max-w-[11rem] rounded-md border bg-background px-2 text-sm"
                value={roomValid ? room : ""}
                onChange={(e) => setRoom(e.target.value)}
              >
                <option value="">Classroom…</option>
                {rooms.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
                <option value="device">This phone&apos;s location</option>
              </select>
            )}
            <Input
              type="number"
              min={5}
              max={480}
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
              className="h-8 w-20"
              aria-label="Duration in minutes"
            />
            <span className="text-xs text-muted-foreground">min</span>
            <Button size="sm" onClick={start} disabled={busy || minutes < 5 || minutes > 480}>
              <Play className="mr-1 h-4 w-4" />
              Start
            </Button>
          </div>
        )}
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={newCode}>
          <KeyRound className="mr-1 h-4 w-4" />
          New class code
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setShowCodes((v) => !v)}>
          {showCodes ? "Hide codes" : "Manage codes"}
        </Button>
      </div>
      {shownCode && (
        <Notice tone="success">
          Class code <span className="font-mono text-base font-bold">{shownCode.code}</span> (valid
          until {formatInZone(shownCode.expires_at, tz)}). It is shown only now — activated students
          enter it on their check-in page or home page to join this subject.
        </Notice>
      )}
      {showCodes && (
        <ul className="space-y-1 text-xs">
          {codes.data?.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2">
              <span>
                Issued {formatInZone(c.created_at, tz)} ·{" "}
                {c.revoked_at
                  ? "revoked"
                  : new Date(c.expires_at) < new Date()
                    ? "expired"
                    : `valid until ${formatInZone(c.expires_at, tz)}`}
              </span>
              {!c.revoked_at && new Date(c.expires_at) > new Date() && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 text-destructive"
                  onClick={async () => {
                    const r = await revokeSubjectCode({ data: { codeId: c.id } });
                    if (!r.ok) toast.error(r.message);
                    qc.invalidateQueries({ queryKey: ["subject-codes", s.id] });
                  }}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
          {codes.data?.length === 0 && <li className="text-muted-foreground">No codes issued.</li>}
        </ul>
      )}
    </li>
  );
}

function NewSubject({
  teacherId,
  onCreated,
}: {
  teacherId: string | undefined;
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [courseMenuOpen, setCourseMenuOpen] = useState(false);
  const [f, setF] = useState({ name: "", code: "", courses: [] as string[], semester: "" });
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!teacherId) return;
    if (f.courses.length === 0) {
      setErr("Select at least one course / stream.");
      return;
    }
    const { error } = await supabase.from("subjects").insert({
      teacher_id: teacherId,
      name: f.name,
      code: f.code,
      course: f.courses.join(", "),
      courses: f.courses,
      semester: f.semester,
    });
    if (error) {
      setErr(
        error.code === "23505"
          ? "A subject with this code already exists for one or more selected courses and semesters. Remove those courses or use a section suffix, e.g. CS101-A."
          : error.message,
      );
      return;
    }
    setF({ name: "", code: "", courses: [], semester: "" });
    setOpen(false);
    setErr(null);
    onCreated();
  }
  if (!open)
    return (
      <Button className="mt-3" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Plus className="mr-1 h-4 w-4" />
        Add subject
      </Button>
    );
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 rounded-lg border p-4 sm:grid-cols-2">
      {err && (
        <div className="sm:col-span-2">
          <Notice tone="error">{err}</Notice>
        </div>
      )}
      <div className="space-y-1 sm:col-span-2">
        <Label htmlFor="sn">Subject name</Label>
        <Input
          id="sn"
          required
          autoComplete="off"
          maxLength={120}
          value={f.name}
          onChange={(e) => setF({ ...f, name: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="sc">Code</Label>
        <Input
          id="sc"
          required
          autoComplete="off"
          maxLength={30}
          pattern="[A-Za-z0-9][A-Za-z0-9._/\-]*"
          value={f.code}
          onChange={(e) => setF({ ...f, code: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="ss">Semester</Label>
        <Input
          id="ss"
          required
          maxLength={20}
          value={f.semester}
          onChange={(e) => setF({ ...f, semester: e.target.value })}
        />
      </div>
      <div className="space-y-1 sm:col-span-2">
        <fieldset>
          <legend className="text-sm font-medium">Course / stream</legend>
          <p className="mb-2 text-xs text-muted-foreground">
            Select one or more programmes for this subject. One shared QR session works for all
            selected courses, with separate per-course attendance views and Excel exports.
          </p>
          <Popover open={courseMenuOpen} onOpenChange={setCourseMenuOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                aria-expanded={courseMenuOpen}
                className="w-full justify-between font-normal"
              >
                <span className="truncate text-left">
                  {f.courses.length > 0 ? f.courses.join(", ") : "Select programme(s)…"}
                </span>
                <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-2">
              <div className="grid gap-1">
                {PROGRAMMES.map((p) => (
                  <label
                    key={p.code}
                    className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm hover:bg-accent"
                  >
                    <input
                      type="checkbox"
                      checked={f.courses.includes(p.name)}
                      onChange={(e) =>
                        setF((current) => ({
                          ...current,
                          courses: e.target.checked
                            ? [...current.courses, p.name]
                            : current.courses.filter((course) => course !== p.name),
                        }))
                      }
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        </fieldset>
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <Button size="sm">Create</Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
