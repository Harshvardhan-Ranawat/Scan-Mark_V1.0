import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCsv, buildXlsx, csvEscape, parseCsv, unguard, type ExportRow } from "@/lib/export";
import { compareExport } from "@/lib/export-verify";

const rows: ExportRow[] = [
  {
    student_name: "Asha Verma",
    enrollment_no: "0021FS001",
    subject_name: "Forensics",
    subject_code: "FS301",
    marked_at: "2026-10-21T04:35:12.123456+00:00",
    gps_lat: "23.0230",
    gps_lng: "72.5714",
    effective_status: "present",
    record_hash: "a".repeat(64),
    ledger_index: 7,
  },
  {
    student_name: '=HYPERLINK("http://x")',
    enrollment_no: "00000012345678901234",
    subject_name: "Forensics",
    subject_code: "FS301",
    marked_at: "2026-10-21T18:40:00+00:00",
    gps_lat: null,
    gps_lng: null,
    effective_status: "present",
    record_hash: "b".repeat(64),
    ledger_index: 9,
  },
];

describe("CSV export", () => {
  it("has the required columns, labels the time zone and formats in Asia/Kolkata", () => {
    const [header, r1, r2] = parseCsv(buildCsv(rows, "Asia/Kolkata"));
    expect(header).toEqual([
      "S.No",
      "Student Name",
      "Enrollment No",
      "Subject",
      "Day",
      "Date",
      "Time (Asia/Kolkata)",
      "Latitude",
      "Longitude",
      "Map Link",
      "Effective Status",
      "Record Hash",
      "Block Index",
    ]);
    expect(r1!.slice(4, 7)).toEqual(["Wednesday", "2026-10-21", "10:05:12"]);
    // 18:40 UTC is the next day in IST
    expect(r2!.slice(4, 7)).toEqual(["Thursday", "2026-10-22", "00:10:00"]);
  });

  it("keeps enrollment as exact text and coordinates at 4 decimals; blank when not captured", () => {
    const [, r1, r2] = parseCsv(buildCsv(rows));
    expect(r1![2]).toBe("0021FS001");
    expect(r2![2]).toBe('="00000012345678901234"');
    expect(unguard(r2![2]!)).toBe("00000012345678901234");
    expect(r1!.slice(7, 10)).toEqual([
      "23.0230",
      "72.5714",
      "https://www.google.com/maps?q=23.0230,72.5714",
    ]);
    expect(r2!.slice(7, 10)).toEqual(["", "", ""]);
  });

  it("wraps 12-digit numeric enrollment numbers for Excel while keeping verification intact", () => {
    const twelveDigit: ExportRow = { ...rows[0]!, enrollment_no: "250447003027" };
    const csv = buildCsv([twelveDigit], "Asia/Kolkata");
    const [, r1] = parseCsv(csv);
    expect(r1![2]).toBe('="250447003027"');
    expect(compareExport(csv, [twelveDigit], "Asia/Kolkata").matched).toBe(1);
  });

  it("neutralises formula injection and escapes quotes/commas", () => {
    expect(csvEscape("=1+1")).toBe("'=1+1");
    expect(csvEscape("+1")).toBe("'+1");
    expect(csvEscape("-2")).toBe("'-2");
    expect(csvEscape("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvEscape('a,"b"')).toBe('"a,""b"""');
    const [, , r2] = parseCsv(buildCsv(rows));
    expect(r2![1]!.startsWith("'=")).toBe(true);
  });
});

describe("XLSX export", () => {
  it("is a valid zip whose sheet stores enrollment as text-formatted inline strings", () => {
    const dir = mkdtempSync(join(tmpdir(), "xlsx-"));
    const file = join(dir, "t.xlsx");
    writeFileSync(file, buildXlsx(rows));
    const py = `import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(z.read('xl/worksheets/sheet1.xml').decode())`;
    const sheet = execFileSync("python3", ["-I", "-c", py, file]).toString();
    expect(sheet).toContain(
      '<c r="C3" t="inlineStr" s="1"><is><t xml:space="preserve">00000012345678901234</t></is></c>',
    );
    expect(sheet).toContain(
      '<c r="H1" t="inlineStr" s="1"><is><t xml:space="preserve">Latitude</t></is></c>',
    );
    expect(sheet).toContain(
      '<c r="I1" t="inlineStr" s="1"><is><t xml:space="preserve">Longitude</t></is></c>',
    );
    expect(sheet).toContain(
      '<c r="H2" t="inlineStr" s="1"><is><t xml:space="preserve">23.0230</t></is></c>',
    );
    expect(sheet).toContain(
      '<c r="I2" t="inlineStr" s="1"><is><t xml:space="preserve">72.5714</t></is></c>',
    );
    expect(sheet).toContain('<c r="A2"><v>1</v></c>');
    expect(sheet).not.toContain("<f>");
  });
});

describe("CSV verification", () => {
  const csv = buildCsv(rows, "Asia/Kolkata");
  it("accepts an untouched export", () => {
    expect(compareExport(csv, rows, "Asia/Kolkata")).toMatchObject({
      headerOk: true,
      matched: 2,
      altered: [],
      missing: [],
      extra: [],
    });
  });
  it("detects altered, missing and extra rows", () => {
    const lines = csv.split("\r\n");
    const altered = lines[1]!.replace("10:05:12", "09:05:12").replace("Asha Verma", "Asha V");
    const extra = lines[2]!.replace("b".repeat(64), "c".repeat(64));
    const tampered = [lines[0], altered, extra, ""].join("\r\n");
    const d = compareExport(tampered, rows, "Asia/Kolkata");
    expect(d.altered.map((a) => a.field).sort()).toEqual(["Student Name", "Time (Asia/Kolkata)"]);
    expect(d.missing.map((m) => m.enrollmentNo)).toEqual(["00000012345678901234"]);
    expect(d.extra).toHaveLength(1);
  });
  it("rejects an export viewed in a different time zone header", () => {
    expect(compareExport(buildCsv(rows, "UTC"), rows, "Asia/Kolkata").headerOk).toBe(false);
  });
});
