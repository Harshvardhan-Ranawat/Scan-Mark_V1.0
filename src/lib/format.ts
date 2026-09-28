export function fmtDay(d: string | Date) {
  return new Date(d).toLocaleDateString(undefined, { weekday: "long" });
}
export function fmtDate(d: string | Date) {
  return new Date(d).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}
export function fmtTime(d: string | Date) {
  return new Date(d).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export type AttRow = { enrollment_no: string; student_name: string; marked_at: string; ledger_index?: number | null; record_hash?: string | null };

export function downloadCsv(filename: string, subject: string, rows: AttRow[]) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = [
    ["Enrollment No", "Name", "Subject", "Day", "Date", "Time"].join(","),
    ...rows.map((r) =>
      [r.enrollment_no, r.student_name, subject, fmtDay(r.marked_at), fmtDate(r.marked_at), fmtTime(r.marked_at)]
        .map(esc)
        .join(","),
    ),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
