import { CSV_COLUMNS, exportTable, headerRow, parseCsv, unguard, type ExportRow } from "./export";

export type ExportDiff = {
  headerOk: boolean;
  headerProblem: string | null;
  matched: number;
  altered: { line: number; recordHash: string; field: string; csv: string; expected: string }[];
  missing: { recordHash: string; studentName: string; enrollmentNo: string }[];
  extra: { line: number; recordHash: string; reason: string }[];
};

/**
 * Compares an exported CSV against the authoritative rows of ONE session (the explicit
 * verification scope). Rows are matched by Record Hash; every displayed field is
 * re-rendered from the database values (same time zone) and compared exactly, so an edited
 * name, enrollment, date/time, coordinate, status or block index is reported.
 */
export function compareExport(csvText: string, dbRows: ExportRow[], timeZone: string): ExportDiff {
  const [header, ...body] = parseCsv(csvText);
  const expectedHeader = headerRow(timeZone);
  const diff: ExportDiff = {
    headerOk: true,
    headerProblem: null,
    matched: 0,
    altered: [],
    missing: [],
    extra: [],
  };
  if (
    !header ||
    header.length !== expectedHeader.length ||
    header.some((h, i) => h.trim() !== expectedHeader[i])
  ) {
    diff.headerOk = false;
    diff.headerProblem = `Expected columns: ${expectedHeader.join(", ")}`;
    return diff;
  }
  const hashCol = CSV_COLUMNS.indexOf("Record Hash");
  const expected = new Map<string, string[]>();
  exportTable(dbRows, timeZone).forEach((cells, i) => expected.set(dbRows[i]!.record_hash, cells));
  const seen = new Set<string>();

  body.forEach((raw, idx) => {
    const line = idx + 2;
    const cells = raw.map(unguard);
    const hash = (cells[hashCol] ?? "").trim().toLowerCase();
    const want = expected.get(hash);
    if (!want) {
      diff.extra.push({
        line,
        recordHash: hash,
        reason: "No attendance record with this hash in the selected session",
      });
      return;
    }
    if (seen.has(hash)) {
      diff.extra.push({ line, recordHash: hash, reason: "Duplicate row" });
      return;
    }
    seen.add(hash);
    let changed = false;
    expectedHeader.forEach((name, ci) => {
      if (ci === 0) return; // S.No is positional
      const got = (cells[ci] ?? "").trim();
      if (got !== want[ci]) {
        changed = true;
        diff.altered.push({ line, recordHash: hash, field: name, csv: got, expected: want[ci]! });
      }
    });
    if (!changed) diff.matched++;
  });

  for (const r of dbRows) {
    if (!seen.has(r.record_hash))
      diff.missing.push({
        recordHash: r.record_hash,
        studentName: r.student_name,
        enrollmentNo: r.enrollment_no,
      });
  }
  return diff;
}
