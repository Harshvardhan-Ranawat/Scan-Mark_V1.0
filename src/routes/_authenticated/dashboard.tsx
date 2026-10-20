import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Play, Trash2, Download, LogOut, Users, Smartphone, Copy, KeyRound, QrCode } from "lucide-react";
import { downloadCsv, fmtDate, fmtDay, fmtTime } from "@/lib/format";
import { useRoles } from "@/lib/roles";
import { StatusBadge } from "@/components/StatusBadge";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard — ScanMark" },
      { name: "description", content: "Manage subjects and attendance sessions." },
      { property: "og:title", content: "Dashboard — ScanMark" },
      { property: "og:description", content: "Manage subjects and attendance sessions." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});

const COURSE_OPTIONS = ["Msc Cybersecurity", "Msc DFIS", "M.Tech AIds"] as const;
const SEMESTER_OPTIONS = ["sem1", "sem2", "sem3", "sem4"] as const;

function Dashboard() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const roles = useRoles();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [course, setCourse] = useState<string>("");
  const [sem, setSem] = useState<string>("");
  const [qrSubject, setQrSubject] = useState<{ name: string; code: string; course?: string; semester?: string } | null>(null);

  const isStaff = roles.data?.some((r) => r !== "student");
  const isCoord = roles.data?.some((r) => r === "coordinator" || r === "dean");

  const subjects = useQuery({
    queryKey: ["subjects"],
    enabled: !!isStaff,
    refetchInterval: 4000,
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await supabase.from("subjects").select("*").eq("teacher_id", u.user?.id ?? "").order("created_at")).data ?? [];
    },
  });

  const sessions = useQuery({
    queryKey: ["sessions"],
    enabled: !!isStaff,
    refetchInterval: 3000,
    queryFn: async () =>
      (await supabase.from("sessions").select("id, created_at, status, expires_at, subject_id, subjects(name), attendance(count)").eq("teacher_id", (await supabase.auth.getUser()).data.user?.id ?? "").order("created_at", { ascending: false }).limit(50)).data ?? [],
  });

  const isCoordOnly = roles.data?.includes("coordinator");
  const isDean = roles.data?.includes("dean");
  const awaiting = useQuery({
    queryKey: ["awaiting", isCoordOnly, isDean],
    enabled: !!(isCoordOnly || isDean),
    refetchInterval: 4000,
    queryFn: async () => {
      const want = [isCoordOnly && "finalized", isDean && "approved"].filter(Boolean) as string[];
      return (await supabase.from("sessions").select("id, created_at, status, subjects(name, code), attendance(count)").in("status", want).order("created_at", { ascending: false }).limit(50)).data ?? [];
    },
  });

  // Supabase Realtime channel for instant live updates across sessions, attendance, and subjects
  useEffect(() => {
    const ch = supabase
      .channel("dashboard-realtime-feed")
      .on("postgres_changes", { event: "*", schema: "public", table: "sessions" }, () => {
        qc.invalidateQueries({ queryKey: ["sessions"] });
        qc.invalidateQueries({ queryKey: ["awaiting"] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance" }, () => {
        qc.invalidateQueries({ queryKey: ["sessions"] });
        qc.invalidateQueries({ queryKey: ["awaiting"] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "subjects" }, () => {
        qc.invalidateQueries({ queryKey: ["subjects"] });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(ch);
    };
  }, [qc]);

  async function addSubject(e: React.FormEvent) {
    e.preventDefault();
    if (!course) {
      toast.error("Please select a course");
      return;
    }
    if (!sem) {
      toast.error("Please select a semester");
      return;
    }

    const finalCode = code.trim().toUpperCase();

    const { error } = await supabase.from("subjects").insert({
      name: name.trim(),
      code: finalCode,
      course: course,
      semester: sem,
    });
    if (error) { toast.error(error.message); return; }
    toast.success(`Subject created! Activation Code: ${finalCode}`);
    setName(""); setCode(""); setCourse(""); setSem("");
    qc.invalidateQueries({ queryKey: ["subjects"] });
  }

  async function delSubject(id: string) {
    if (!confirm("Delete this subject and all its attendance?")) return;
    await supabase.from("subjects").delete().eq("id", id);
    qc.invalidateQueries();
  }

  async function start(subjectId: string) {
    const { data, error } = await supabase.rpc("start_session", { _subject_id: subjectId, _minutes: 60 });
    if (error) { toast.error(error.message); return; }
    nav({ to: "/session/$id", params: { id: data as string } });
  }

  async function exportSession(id: string, subject: string, created: string) {
    const { data } = await supabase.from("attendance").select("enrollment_no, student_name, marked_at, gps_lat, gps_lng, students(name)").eq("session_id", id).order("marked_at");
    downloadCsv(`${subject}-${fmtDate(created)}.csv`, subject, data ?? []);
  }

  async function signOut() {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    nav({ to: "/auth", replace: true });
  }

  if (roles.isSuccess && roles.data.length === 0) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-sm rounded-xl border bg-card p-8 text-center">
          <h1 className="text-xl font-semibold">Awaiting approval</h1>
          <p className="mt-2 text-sm text-muted-foreground">Your request for a program coordinator or dean account is waiting for the dean's approval. Sign in again once approved.</p>
          <Button variant="ghost" className="mt-6" onClick={signOut}><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
        </div>
      </main>
    );
  }

  if (roles.isSuccess && !isStaff) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-sm rounded-xl border bg-card p-8 text-center">
          <h1 className="text-xl font-semibold">You're signed in as a student</h1>
          <p className="mt-2 text-sm text-muted-foreground">Scan the QR code shown in class to mark attendance.</p>
          <Button variant="ghost" className="mt-6" onClick={signOut}><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
        </div>
      </main>
    );
  }

  const PUBLIC_ORIGIN = "https://build-your-dreams-139.lovable.app";

  return (
    <main className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2.5">
          <span className="font-display text-xl font-bold">ScanMark</span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" /> Live
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TeacherProfile roles={roles.data ?? []} />
          <Button asChild variant="outline" size="sm"><Link to="/devices"><Smartphone className="mr-2 h-4 w-4" />{isCoord ? "Devices & flags" : "Flags"}</Link></Button>
          {isCoord && <Button asChild variant="outline" size="sm"><Link to="/roster"><Users className="mr-2 h-4 w-4" />Roster</Link></Button>}
          <Button variant="ghost" size="sm" onClick={signOut}><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
        </div>
      </header>

      {isDean && <RoleRequests />}

      {!!awaiting.data?.length && (
        <section className="mx-auto mb-8 max-w-5xl px-6">
          <div className="rounded-xl border border-primary/40 bg-card p-6">
            <h2 className="text-lg font-semibold">Awaiting your action</h2>
            <ul className="mt-3 divide-y">
              {(awaiting.data as any[]).map((s) => (
                <li key={s.id} className="flex items-center justify-between py-3">
                  <div>
                    <div className="flex items-center gap-2 font-medium">{s.subjects?.name}<StatusBadge status={s.status} /></div>
                    <div className="text-xs text-muted-foreground">{s.subjects?.code} · {fmtDate(s.created_at)} · {s.attendance?.[0]?.count ?? 0} present</div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => nav({ to: "/session/$id", params: { id: s.id } })}>{s.status === "finalized" ? "Review & approve" : "Review & ratify"}</Button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <div className="mx-auto grid max-w-5xl gap-8 px-6 pb-16 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">Your subjects</h2>
          <form onSubmit={addSubject} className="mt-4 grid grid-cols-2 gap-3">
            <Input
              placeholder="Subject name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="col-span-2"
            />
            <Input
              placeholder="Code / Activation Code (e.g. CS101)"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="col-span-2"
            />

            <div className="col-span-2 grid grid-cols-2 gap-2">
              <Select value={course} onValueChange={setCourse}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select Course" />
                </SelectTrigger>
                <SelectContent>
                  {COURSE_OPTIONS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={sem} onValueChange={setSem}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select Semester" />
                </SelectTrigger>
                <SelectContent>
                  {SEMESTER_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button className="col-span-2 mt-1">Add Subject</Button>
          </form>

          <ul className="mt-6 divide-y">
            {subjects.data?.map((s: any) => {
              const displayActCode = s.code || 'SUB-ACT';
              return (
                <li key={s.id} className="flex items-center justify-between py-3">
                  <div>
                    <div className="font-medium">{s.name}</div>
                    <div className="text-xs text-muted-foreground">{[s.code, s.course, s.semester].filter(Boolean).join(" · ")}</div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="flex items-center gap-1 text-xs">
                        <KeyRound className="h-3.5 w-3.5 text-muted-foreground" />
                        <code className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-semibold text-primary">
                          {displayActCode}
                        </code>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-5 w-5 p-0"
                          title="Copy activation code"
                          onClick={() => {
                            navigator.clipboard.writeText(displayActCode);
                            toast.success(`Copied code: ${displayActCode}`);
                          }}
                        >
                          <Copy className="h-3 w-3 text-muted-foreground hover:text-foreground" />
                        </Button>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs font-medium gap-1 px-2"
                        onClick={() => setQrSubject(s)}
                      >
                        <QrCode className="h-3 w-3 text-primary" /> Activation QR
                      </Button>
                    </div>
                  </div>
                  <div className="flex gap-1">
                    <Button size="sm" onClick={() => start(s.id)}><Play className="mr-1 h-4 w-4" />Start</Button>
                    <Button size="icon" variant="ghost" onClick={() => delSubject(s.id)}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                </li>
              );
            })}
            {subjects.data?.length === 0 && <li className="py-6 text-sm text-muted-foreground">Add your first subject to begin.</li>}
          </ul>
        </section>

        <section className="rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">Past sessions</h2>
          <ul className="mt-4 divide-y">
            {sessions.data?.map((s: any) => (
              <li key={s.id} className="flex items-center justify-between py-3">
                <button className="text-left" onClick={() => nav({ to: "/session/$id", params: { id: s.id } })}>
                  <div className="flex items-center gap-2 font-medium">{s.subjects?.name}<StatusBadge status={s.status === "open" && new Date(s.expires_at) <= new Date() ? "finalized" : s.status} /></div>
                  <div className="text-xs text-muted-foreground">
                    {fmtDay(s.created_at)}, {fmtDate(s.created_at)} · {fmtTime(s.created_at)} · {s.attendance?.[0]?.count ?? 0} present
                  </div>
                </button>
                <Button size="icon" variant="ghost" onClick={() => exportSession(s.id, s.subjects?.name ?? "subject", s.created_at)}><Download className="h-4 w-4" /></Button>
              </li>
            ))}
            {sessions.data?.length === 0 && <li className="py-6 text-sm text-muted-foreground">No sessions yet.</li>}
          </ul>
        </section>
      </div>

      {/* Modal Dialog for Student Activation QR Code */}
      <Dialog open={!!qrSubject} onOpenChange={(open) => !open && setQrSubject(null)}>
        {qrSubject && (
          <DialogContent className="max-w-md text-center">
            <DialogHeader className="text-center sm:text-center">
              <DialogTitle className="text-xl font-bold">{qrSubject.name}</DialogTitle>
              <DialogDescription>
                Student Account Activation QR Code
              </DialogDescription>
            </DialogHeader>

            <div className="my-4 flex flex-col items-center">
              <div className="rounded-xl bg-card p-4 border shadow-sm">
                <QRCodeSVG
                  value={`${PUBLIC_ORIGIN}/activate?code=${qrSubject.code}`}
                  size={240}
                  level="M"
                />
              </div>

              <div className="mt-4 flex flex-col items-center gap-1">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Activation Code
                </span>
                <div className="flex items-center gap-2">
                  <code className="rounded-md bg-primary/10 px-3 py-1 font-mono text-xl font-bold text-primary tracking-wider">
                    {qrSubject.code}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      navigator.clipboard.writeText(qrSubject.code);
                      toast.success(`Copied activation code: ${qrSubject.code}`);
                    }}
                  >
                    <Copy className="mr-1 h-3.5 w-3.5" /> Copy
                  </Button>
                </div>
              </div>

              <p className="mt-4 text-xs text-muted-foreground max-w-xs">
                Students can point their camera at this QR code to open the Student Activation page pre-filled with this code!
              </p>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </main>
  );
}

function RoleRequests() {
  const qc = useQueryClient();
  const reqs = useQuery({
    queryKey: ["role-requests"],
    queryFn: async () =>
      ((await (supabase as any).from("role_requests").select("id, email, requested_role, created_at").eq("status", "pending").order("created_at")).data ?? []) as { id: string; email: string; requested_role: string; created_at: string }[],
  });
  async function decide(id: string, approve: boolean) {
    const { error } = await (supabase as any).rpc("decide_role_request", { _id: id, _approve: approve });
    if (error) { toast.error(error.message); return; }
    toast.success(approve ? "Approved" : "Rejected");
    qc.invalidateQueries({ queryKey: ["role-requests"] });
  }
  if (!reqs.data?.length) return null;
  return (
    <section className="mx-auto mb-8 max-w-5xl px-6">
      <div className="rounded-xl border border-primary/40 bg-card p-6">
        <h2 className="text-lg font-semibold">Account requests</h2>
        <ul className="mt-3 divide-y">
          {reqs.data.map((r) => (
            <li key={r.id} className="flex items-center justify-between py-3">
              <div>
                <div className="font-medium">{r.email}</div>
                <div className="text-xs text-muted-foreground">Wants: {r.requested_role === "coordinator" ? "Program coordinator" : "Dean"} · {fmtDate(r.created_at)}</div>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => decide(r.id, true)}>Approve</Button>
                <Button size="sm" variant="outline" onClick={() => decide(r.id, false)}>Reject</Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function TeacherProfile({ roles }: { roles: string[] }) {
  const [user, setUser] = useState<{ email: string; name: string; designation: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [nameVal, setNameVal] = useState("");
  const [desigVal, setDesigVal] = useState("");

  const defaultRoleDesig = roles.filter((r) => r !== "student").map((r) => (r === "coordinator" ? "Program Coordinator" : r === "dean" ? "Dean" : "Faculty / Professor")).join(" · ") || "Faculty";

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const u = data.user;
      if (u) {
        setUser({
          email: u.email ?? "",
          name: (u.user_metadata?.['full_name'] as string) || "",
          designation: (u.user_metadata?.['designation'] as string) || "",
        });
      }
    });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const name = nameVal.trim();
    const designation = desigVal.trim();
    if (name.length < 2 || name.length > 100) { toast.error("Enter your full name"); return; }
    const finalDesig = designation || defaultRoleDesig;
    const { error } = await supabase.auth.updateUser({
      data: { full_name: name, designation: finalDesig }
    });
    if (error) { toast.error(error.message); return; }
    setUser((u) => (u ? { ...u, name, designation: finalDesig } : u));
    setEditing(false);
    toast.success("Profile updated");
  }

  if (!user) return null;
  const currentDesig = user.designation || defaultRoleDesig;

  if (editing) return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-1.5 p-1 rounded-lg border bg-card shadow-xs">
      <Input
        autoFocus
        className="h-8 w-32 text-xs"
        placeholder="Full Name"
        value={nameVal}
        onChange={(e) => setNameVal(e.target.value)}
      />
      <Input
        className="h-8 w-36 text-xs"
        placeholder="Designation"
        value={desigVal}
        onChange={(e) => setDesigVal(e.target.value)}
      />
      <Button size="sm" className="h-8 text-xs" type="submit">Save</Button>
      <Button size="sm" variant="ghost" className="h-8 text-xs px-2" type="button" onClick={() => setEditing(false)}>Cancel</Button>
    </form>
  );

  return (
    <button
      type="button"
      onClick={() => {
        setNameVal(user.name);
        setDesigVal(user.designation || defaultRoleDesig);
        setEditing(true);
      }}
      className="flex items-center gap-2 rounded-full border bg-card px-3 py-1 text-left hover:border-primary/50 transition-colors shadow-2xs"
      title="Click to edit Name and Designation"
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">
        {(user.name || user.email)[0]?.toUpperCase()}
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold text-foreground">{user.name || "Add your name"}</span>
        <span className="block text-[11px] font-medium text-primary">{currentDesig}</span>
      </span>
    </button>
  );
}
