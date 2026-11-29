import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ArrowDownAZ, ArrowUpDown, Copy, KeyRound, Upload, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Card, Notice } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { unwrap, useMe } from "@/lib/auth";
import { PROGRAMMES } from "@/lib/config";
import { csvEscape, download, parseCsv } from "@/lib/export";
import { importRosterFn, issueStudentResetCode } from "@/lib/staff.functions";

/**
 * Student registration belongs to the programme coordinator (their programme only); it issues
 * each student a personal single-use activation code, shown/downloaded once. The dean gets a
 * read-only list (plus password reset codes).
 */
export function StudentsPanel({ canRegister }: { canRegister: boolean }) {
  return (
    <div className="space-y-6">
      {canRegister && <AddStudent />}
      <RosterTable canRegister={canRegister} />
    </div>
  );
}

function AddStudent() {
  const me = useMe();
  const qc = useQueryClient();
  const programme = me.data?.programme;
  const subjects = useQuery({
    queryKey: ["subjects-for-students", programme?.code],
    enabled: !!programme,
    queryFn: async () =>
      unwrap(
        await supabase
          .from("subjects")
          .select("id, name, code, course, semester, teacher_id")
          .ilike("course", programme!.name)
          .order("course")
          .order("semester")
          .order("name")
          .order("code"),
      ),
  });
  const [f, setF] = useState({ enrollment: "", name: "", subjectId: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [issued, setIssued] = useState<{
    enrollment_no: string;
    name: string;
    code: string;
  } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const sub = subjects.data?.find((s) => s.id === f.subjectId);
    if (!sub) {
      setErr("Choose a subject.");
      return;
    }
    setBusy(true);
    setErr(null);
    setIssued(null);
    try {
      const r = await importRosterFn({
        data: {
          rows: [
            {
              enrollment_no: f.enrollment,
              name: f.name,
              course: sub.course,
              semester: sub.semester,
              subject_codes: sub.code,
            },
          ],
        },
      });
      if (!r.ok) {
        setErr(
          ("errors" in r && r.errors?.map((x) => x.message).join("; ")) ||
            r.message ||
            "Could not add the student.",
        );
        return;
      }
      const code = r.codes?.[0];
      if (code) setIssued(code);
      else toast.success("Student is already activated; they were enrolled in the subject.");
      setF({ enrollment: "", name: "", subjectId: f.subjectId });
      qc.invalidateQueries({ queryKey: ["roster"] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title={
        <span className="inline-flex items-center gap-2">
          <UserPlus className="h-5 w-5" />
          Add a student
        </span>
      }
    >
      <form
        onSubmit={submit}
        className="grid gap-3 sm:grid-cols-[1fr_1.4fr_1.4fr_auto] sm:items-end"
      >
        <div className="space-y-1">
          <Label htmlFor="as-enr">Enrollment number</Label>
          <Input
            id="as-enr"
            required
            maxLength={40}
            value={f.enrollment}
            onChange={(e) => setF({ ...f, enrollment: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="as-name">Full name</Label>
          <Input
            id="as-name"
            required
            minLength={2}
            maxLength={100}
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="as-sub">Subject</Label>
          <select
            id="as-sub"
            required
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={f.subjectId}
            onChange={(e) => setF({ ...f, subjectId: e.target.value })}
          >
            <option value="">Select…</option>
            {subjects.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name} ({s.course}, sem {s.semester})
              </option>
            ))}
          </select>
        </div>
        <Button disabled={busy}>{busy ? "Adding…" : "Add & get code"}</Button>
      </form>
      {subjects.data?.length === 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Create a subject first (Subjects & sessions tab).
        </p>
      )}
      {err && (
        <div className="mt-3">
          <Notice tone="error">{err}</Notice>
        </div>
      )}
      {issued && (
        <div className="mt-3">
          <Notice tone="success">
            Activation code for <b>{issued.name}</b> ({issued.enrollment_no}):{" "}
            <span className="font-mono text-base font-bold">{issued.code}</span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-2 h-7"
              onClick={() => {
                navigator.clipboard?.writeText(issued.code);
                toast.success("Code copied");
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
            <div className="mt-1 text-xs">
              Give it to the student privately. It is shown only now, works once, for this
              enrollment only, for 30 days. The student opens <b>/activate</b> on their own phone.
            </div>
          </Notice>
        </div>
      )}
    </Card>
  );
}

const ROSTER_KEYS = ["enrollment_no", "name", "course", "semester", "subject_codes"] as const;
type SortKey = "course_enrollment" | "enrollment" | "name" | "semester" | "status";
type SubjectInfo = { name: string; code: string };

const natCmp = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").localeCompare(b ?? "", undefined, { numeric: true, sensitivity: "base" });

function studentSubjectsOf(s: { student_subjects: unknown }): SubjectInfo[] {
  return (s.student_subjects as { subjects: SubjectInfo | null }[])
    .map((x) => x.subjects)
    .filter((sub): sub is SubjectInfo => !!sub)
    .sort((a, b) => natCmp(a.name, b.name) || natCmp(a.code, b.code));
}

function RosterTable({ canRegister }: { canRegister: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ row: number; message: string }[] | null>(null);
  const [filter, setFilter] = useState("");
  const [courseFilter, setCourseFilter] = useState<string>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortKey>("course_enrollment");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const students = useQuery({
    queryKey: ["roster"],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("students")
          .select(
            "id, enrollment_no, name, course, semester, activated_at, student_subjects(subjects(name, code))",
          )
          .order("enrollment_no")
          .limit(5000),
      ),
  });

  const allStudents = useMemo(() => students.data ?? [], [students.data]);

  // Distinct courses present in the student list, preserving configured programme order first.
  const courseOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of allStudents) {
      const c = s.course?.trim() || "Unassigned";
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const ordered: { name: string; count: number }[] = [];
    for (const p of PROGRAMMES) {
      const count = counts.get(p.name);
      if (count) {
        ordered.push({ name: p.name, count });
        counts.delete(p.name);
      }
    }
    for (const [name, count] of [...counts.entries()].sort((a, b) => natCmp(a[0], b[0]))) {
      ordered.push({ name, count });
    }
    return ordered;
  }, [allStudents]);

  // Distinct subject names scoped to the currently selected course filter.
  const subjectOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of allStudents) {
      const c = s.course?.trim() || "Unassigned";
      if (courseFilter !== "all" && c !== courseFilter) continue;
      for (const sub of studentSubjectsOf(s)) set.add(sub.name);
    }
    return [...set].sort(natCmp);
  }, [allStudents, courseFilter]);

  function toggleHeaderSort(key: SortKey) {
    if (sortBy === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(key);
      setSortDir("asc");
    }
  }

  async function upload(file: File) {
    setBusy(true);
    setErrors(null);
    try {
      const [head, ...body] = parseCsv(await file.text());
      const keys = (head ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
      // "course" is optional: it defaults to the coordinator's programme.
      const missing = ROSTER_KEYS.filter((k) => k !== "course" && !keys.includes(k));
      if (missing.length) {
        setErrors([{ row: 0, message: `Missing column(s): ${missing.join(", ")}` }]);
        return;
      }
      const rows = body.map((r) =>
        Object.fromEntries(ROSTER_KEYS.map((k) => [k, (r[keys.indexOf(k)] ?? "").trim()])),
      ) as Record<(typeof ROSTER_KEYS)[number], string>[];
      const r = await importRosterFn({ data: { rows } });
      if (!r.ok) {
        setErrors(
          ("errors" in r && r.errors) || [{ row: 0, message: r.message ?? "Import failed" }],
        );
        return;
      }
      toast.success(
        `${r.rows} rows imported · ${r.students_created} new students · ${r.enrolments_added} enrolments`,
      );
      if (r.codes?.length) {
        // Plain codes exist only in this response; save them now.
        const lines = [
          ["enrollment_no", "name", "activation_code"],
          ...r.codes.map((c) => [c.enrollment_no, c.name, c.code]),
        ];
        download(
          `activation-codes-${new Date().toISOString().slice(0, 10)}.csv`,
          "\uFEFF" + lines.map((l) => l.map(csvEscape).join(",")).join("\r\n"),
          "text/csv;charset=utf-8",
        );
        toast.info(
          "Activation codes downloaded. They cannot be shown again; re-import a student to issue a new code.",
        );
      }
      qc.invalidateQueries({ queryKey: ["roster"] });
    } finally {
      setBusy(false);
    }
  }

  async function reset(id: string) {
    const r = await issueStudentResetCode({ data: { studentId: id } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    toast.success(`Reset code for ${r.name} (${r.enrollment_no}): ${r.code}`, { duration: 60000 });
  }

  const effectiveSubjectFilter =
    subjectFilter === "all" || subjectOptions.includes(subjectFilter) ? subjectFilter : "all";

  const rows = useMemo(() => {
    const q = filter.trim().toUpperCase();
    const filtered = allStudents.filter((s) => {
      const courseName = s.course?.trim() || "Unassigned";
      if (courseFilter !== "all" && courseName !== courseFilter) return false;
      if (effectiveSubjectFilter !== "all") {
        const subs = studentSubjectsOf(s);
        if (!subs.some((sub) => sub.name === effectiveSubjectFilter)) return false;
      }
      if (q && !s.enrollment_no.includes(q) && !s.name.toUpperCase().includes(q)) return false;
      return true;
    });

    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortBy === "course_enrollment") {
        cmp =
          natCmp(a.course, b.course) ||
          natCmp(a.semester, b.semester) ||
          natCmp(a.enrollment_no, b.enrollment_no);
      } else if (sortBy === "enrollment") {
        cmp = natCmp(a.enrollment_no, b.enrollment_no);
      } else if (sortBy === "name") {
        cmp = natCmp(a.name, b.name) || natCmp(a.enrollment_no, b.enrollment_no);
      } else if (sortBy === "semester") {
        cmp =
          natCmp(a.semester, b.semester) ||
          natCmp(a.course, b.course) ||
          natCmp(a.enrollment_no, b.enrollment_no);
      } else if (sortBy === "status") {
        cmp =
          Number(!!b.activated_at) - Number(!!a.activated_at) ||
          natCmp(a.enrollment_no, b.enrollment_no);
      }
      return cmp * dir;
    });
  }, [allStudents, courseFilter, effectiveSubjectFilter, filter, sortBy, sortDir]);

  const sortArrow = (key: SortKey) => (sortBy === key ? (sortDir === "asc" ? " ↑" : " ↓") : "");

  return (
    <Card
      title="Students"
      actions={
        canRegister && (
          <Button asChild size="sm" disabled={busy}>
            <label className="cursor-pointer">
              <Upload className="mr-1 h-4 w-4" />
              {busy ? "Importing…" : "Upload CSV of students"}
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) upload(f);
                  e.target.value = "";
                }}
              />
            </label>
          </Button>
        )
      }
    >
      {canRegister ? (
        <p className="text-sm text-muted-foreground">
          Columns: <code>enrollment_no, name, semester, subject_codes</code> (optional{" "}
          <code>course</code>; it must be your programme). Separate subject codes with{" "}
          <code>;</code>. If any row is invalid, nothing is imported. Personal activation codes are
          single use and valid for 30 days.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          Students are registered by their programme coordinator. You can issue password reset codes
          here.
        </p>
      )}
      {errors && (
        <div className="mt-3">
          <Notice tone="error">
            <div className="font-medium">Nothing was imported. Fix these rows:</div>
            <ul className="mt-1 list-disc pl-5">
              {errors.slice(0, 50).map((e, i) => (
                <li key={i}>
                  {e.row > 0 ? `Row ${e.row + 1}: ` : ""}
                  {e.message}
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      {courseOptions.length > 1 && (
        <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label="Filter by course">
          <Button
            type="button"
            size="sm"
            variant={courseFilter === "all" ? "default" : "outline"}
            onClick={() => setCourseFilter("all")}
          >
            All courses ({allStudents.length})
          </Button>
          {courseOptions.map((c) => (
            <Button
              key={c.name}
              type="button"
              size="sm"
              variant={courseFilter === c.name ? "default" : "outline"}
              onClick={() => setCourseFilter(c.name)}
            >
              {c.name} ({c.count})
            </Button>
          ))}
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
          placeholder="Search enrollment or name"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {subjectOptions.length > 1 && (
          <select
            aria-label="Filter by subject"
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={effectiveSubjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
          >
            <option value="all">All subjects</option>
            {subjectOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <div className="flex items-center gap-1">
          <ArrowDownAZ className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <select
            aria-label="Sort students"
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
          >
            <option value="course_enrollment">Course &amp; Enrollment</option>
            <option value="enrollment">Enrollment</option>
            <option value="name">Name</option>
            <option value="semester">Semester</option>
            <option value="status">Status</option>
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
            title={sortDir === "asc" ? "Ascending order" : "Descending order"}
            aria-label="Toggle sort direction"
          >
            <ArrowUpDown className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-2">
                <button
                  type="button"
                  className="font-medium hover:text-foreground"
                  onClick={() => toggleHeaderSort("enrollment")}
                >
                  Enrollment{sortArrow("enrollment")}
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className="font-medium hover:text-foreground"
                  onClick={() => toggleHeaderSort("name")}
                >
                  Name{sortArrow("name")}
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className="font-medium hover:text-foreground"
                  onClick={() => toggleHeaderSort("course_enrollment")}
                >
                  Course{sortArrow("course_enrollment")}
                </button>
              </th>
              <th>
                <button
                  type="button"
                  className="font-medium hover:text-foreground"
                  onClick={() => toggleHeaderSort("semester")}
                >
                  Sem{sortArrow("semester")}
                </button>
              </th>
              <th>Subjects</th>
              <th>
                <button
                  type="button"
                  className="font-medium hover:text-foreground"
                  onClick={() => toggleHeaderSort("status")}
                >
                  Status{sortArrow("status")}
                </button>
              </th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.slice(0, 500).map((s) => {
              const subs = studentSubjectsOf(s);
              return (
                <tr key={s.id}>
                  <td className="py-2 font-mono">{s.enrollment_no}</td>
                  <td>{s.name}</td>
                  <td>{s.course}</td>
                  <td>{s.semester}</td>
                  <td className="text-xs">
                    {subs.map((sub, i) => (
                      <span key={`${sub.code}-${i}`} title={sub.code}>
                        {i > 0 ? ", " : ""}
                        {sub.name}
                      </span>
                    ))}
                  </td>
                  <td>
                    {s.activated_at ? (
                      <span className="text-primary">Activated</span>
                    ) : (
                      <span className="text-muted-foreground">Pending</span>
                    )}
                  </td>
                  <td>
                    {s.activated_at && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => reset(s.id)}
                        title="Issue a one-time password reset code"
                      >
                        <KeyRound className="h-4 w-4" />
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-6 text-sm text-muted-foreground">No students.</p>}
      </div>
    </Card>
  );
}
