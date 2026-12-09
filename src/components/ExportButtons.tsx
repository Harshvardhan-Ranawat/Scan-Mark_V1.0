import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { buildCsv, buildXlsx, download, type ExportRow } from "@/lib/export";
import { exportSession } from "@/lib/staff.functions";

function sortRowsByEnrollment(rows: ExportRow[]): ExportRow[] {
  return [...rows].sort((a, b) =>
    a.enrollment_no.localeCompare(b.enrollment_no, undefined, {
      numeric: true,
      sensitivity: "base",
    }),
  );
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export function ExportButtons({
  sessionId,
  baseName,
  courses,
  compact = false,
}: {
  sessionId: string;
  baseName: string;
  courses?: string[];
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);

  async function run(kind: "csv" | "xlsx", courseFilter?: string) {
    setBusy(true);
    try {
      const r = await exportSession({ data: { sessionId } });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      const allRows = r.rows as unknown as ExportRow[];
      const filtered = courseFilter
        ? allRows.filter(
            (row) => (row.student_course ?? "").toLowerCase() === courseFilter.toLowerCase(),
          )
        : allRows;
      if (courseFilter && filtered.length === 0) {
        toast.info(`No present students for ${courseFilter} in this session.`);
        return;
      }
      const sorted = sortRowsByEnrollment(filtered);
      const coursePart = courseFilter ? `-${slug(courseFilter)}` : "";
      const name = `${slug(baseName)}${coursePart}-${sessionId.slice(0, 8)}`;
      if (kind === "csv") {
        download(`${name}.csv`, buildCsv(sorted, r.timeZone), "text/csv;charset=utf-8");
      } else {
        download(
          `${name}.xlsx`,
          buildXlsx(sorted, r.timeZone) as BlobPart,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const courseList = courses?.filter(Boolean) ?? [];
  const multi = courseList.length > 1;

  if (compact) {
    if (multi) {
      return (
        <div className="flex flex-wrap gap-1.5">
          {courseList.map((c) => (
            <Button
              key={c}
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => run("xlsx", c)}
              title={`Download ${c} attendance Excel sheet (.xlsx)`}
            >
              <Download className="mr-1 h-3 w-3" />
              {c} (.xlsx)
            </Button>
          ))}
        </div>
      );
    }
    return (
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={busy}
          onClick={() => run("xlsx")}
          title="Download attendance Excel sheet (.xlsx)"
        >
          <Download className="mr-1 h-3 w-3" />
          Excel
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={busy}
          onClick={() => run("csv")}
          title="Download CSV"
        >
          CSV
        </Button>
      </div>
    );
  }

  if (multi) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {courseList.map((c) => (
          <div key={c} className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5">
            <span className="px-1 text-xs font-medium text-muted-foreground">{c}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => run("xlsx", c)}
              title={`Download ${c} Excel sheet (.xlsx)`}
            >
              <Download className="mr-1 h-3.5 w-3.5" />
              Excel
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => run("csv", c)}
              title={`Download ${c} CSV`}
            >
              CSV
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run("xlsx")}
          title="Download combined Excel sheet (.xlsx) for all courses"
        >
          <Download className="mr-1 h-4 w-4" />
          All (.xlsx)
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run("csv")}
          title="Download combined CSV for all courses"
        >
          All (CSV)
        </Button>
      </div>
    );
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => run("csv")}
        title="CSV with Excel-safe text formatting for long enrollment numbers"
      >
        <Download className="mr-1 h-4 w-4" />
        CSV
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => run("xlsx")}
        title="Excel (.xlsx) with enrollment and GPS coordinates stored as exact text"
      >
        <Download className="mr-1 h-4 w-4" />
        Excel (.xlsx)
      </Button>
    </>
  );
}
