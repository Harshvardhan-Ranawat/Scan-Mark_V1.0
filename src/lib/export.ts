import { DEFAULT_TIMEZONE } from "./config";

export type ExportRow = {
  student_name: string;
  enrollment_no: string;
  student_course?: string | null;
  subject_name: string;
  subject_code: string;
  marked_at: string;
  gps_lat: number | string | null;
  gps_lng: number | string | null;
  effective_status: string;
  record_hash: string;
  ledger_index: number | string;
};

export const CSV_COLUMNS = [
  "S.No",
  "Student Name",
  "Enrollment No",
  "Subject",
  "Day",
  "Date",
  "Time",
  "Latitude",
  "Longitude",
  "Map Link",
  "Effective Status",
  "Record Hash",
  "Block Index",
] as const;

function parts(iso: string, timeZone: string) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long" }).format(d);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(d);
  return { day, date, time };
}

export function formatInZone(iso: string, timeZone = DEFAULT_TIMEZONE) {
  const p = parts(iso, timeZone);
  return `${p.date} ${p.time}`;
}

/** Coordinates as stored (4 decimals) or blank when location was not captured. */
function coord(v: number | string | null): string {
  if (v === null || v === undefined || v === "") return "";
  return Number(v).toFixed(4);
}

export function exportTable(rows: ExportRow[], timeZone = DEFAULT_TIMEZONE): string[][] {
  return rows.map((r, i) => {
    const p = parts(r.marked_at, timeZone);
    const lat = coord(r.gps_lat);
    const lng = coord(r.gps_lng);
    return [
      String(i + 1),
      r.student_name,
      r.enrollment_no,
      `${r.subject_name} (${r.subject_code})`,
      p.day,
      p.date,
      p.time,
      lat,
      lng,
      lat && lng ? `https://www.google.com/maps?q=${lat},${lng}` : "",
      r.effective_status === "present" ? "Present" : r.effective_status,
      r.record_hash,
      String(r.ledger_index),
    ];
  });
}

/** Neutralise spreadsheet formula injection in user-controlled cells. */
export function guardFormula(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

function quoteCsvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function csvEscape(v: string): string {
  return quoteCsvCell(guardFormula(v));
}

/**
 * Formats numeric enrollment IDs (10+ digits or leading-zero digits) as ="..." so Excel,
 * LibreOffice Calc, and Google Sheets display the exact digits instead of 2.50E+11.
 */
function csvCell(v: string, colIndex: number): string {
  if (colIndex === 2 && /^(?:0\d+|\d{10,})$/.test(v)) {
    return quoteCsvCell(`="${v}"`);
  }
  return csvEscape(v);
}

/** Column headers; the time column names the institution time zone it is expressed in. */
export function headerRow(timeZone = DEFAULT_TIMEZONE): string[] {
  const h = [...CSV_COLUMNS] as string[];
  h[6] = `Time (${timeZone})`;
  return h;
}

export function buildCsv(rows: ExportRow[], timeZone = DEFAULT_TIMEZONE): string {
  const header = headerRow(timeZone).map(csvEscape).join(",");
  const body = exportTable(rows, timeZone).map((row) =>
    row.map((cell, ci) => csvCell(cell, ci)).join(","),
  );
  return "\uFEFF" + [header, ...body].join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// Minimal XLSX writer (stored ZIP, no compression). Enrollment and coordinates are written
// as explicitly text-formatted cells so Excel never drops leading zeros or digits.
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, f.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, f.data.length, true);
    cd.setUint32(24, f.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // eslint-disable-next-line no-control-regex -- strip characters that are invalid in XML
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

function colName(i: number) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function buildXlsx(rows: ExportRow[], timeZone = DEFAULT_TIMEZONE): Uint8Array {
  const header = headerRow(timeZone);
  const body = exportTable(rows, timeZone);
  const numericCols = new Set([0, 12]);
  const sheetRows = [header, ...body]
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          const ref = `${colName(ci)}${ri + 1}`;
          if (ri > 0 && numericCols.has(ci) && /^\d+$/.test(v))
            return `<c r="${ref}"><v>${v}</v></c>`;
          // Style 1 = text format (@). Strings are inline, so no formula is ever evaluated.
          return `<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  const enc = new TextEncoder();
  const files = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Attendance" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    {
      name: "xl/styles.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
    },
  ].map((f) => ({ name: f.name, data: enc.encode(f.data) }));
  return zip(files);
}

export function download(filename: string, data: BlobPart, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Parses a CSV produced by buildCsv (RFC 4180 quoting). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '"' && s[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cur);
      cur = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== "" || row.length) {
    row.push(cur);
    if (row.some((x) => x !== "")) rows.push(row);
  }
  return rows;
}

/** Undo guardFormula (and Excel text-formula wrapper on numeric enrollments) for comparison. */
export function unguard(v: string): string {
  const numericFormula = /^="(\d+)"$/.exec(v);
  if (numericFormula) return numericFormula[1]!;
  return /^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v;
}
