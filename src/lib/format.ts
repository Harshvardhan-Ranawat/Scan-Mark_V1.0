export function fmtDay(d: string | Date) {
  return new Date(d).toLocaleDateString(undefined, { weekday: "long" });
}
export function fmtDate(d: string | Date) {
  return new Date(d).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}
export function fmtTime(d: string | Date) {
  return new Date(d).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export type AttRow = { enrollment_no: string; student_name: string; marked_at: string; ledger_index?: number | null; record_hash?: string | null; gps_lat?: number | string | null; gps_lng?: number | string | null; students?: { name: string | null } | null };

export function downloadCsv(filename: string, subject: string, rows: AttRow[]) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = [
    ["S.No", "Student Name", "Enrollment No", "Subject", "Day", "Date", "Time", "Latitude", "Longitude", "Map Link"].join(","),
    ...rows.map((r, i) =>
      [String(i + 1), r.students?.name && r.students.name !== r.enrollment_no ? r.students.name : r.student_name, "\t" + r.enrollment_no, subject, fmtDay(r.marked_at), fmtDate(r.marked_at), fmtTime(r.marked_at),
        r.gps_lat != null ? String(r.gps_lat) : "Not shared", r.gps_lng != null ? String(r.gps_lng) : "Not shared",
        r.gps_lat != null && r.gps_lng != null ? `https://maps.google.com/?q=${r.gps_lat},${r.gps_lng}` : ""]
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
