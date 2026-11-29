import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { buildCsv, buildXlsx, download, type ExportRow } from "@/lib/export";
import { exportSession } from "@/lib/staff.functions";

export function ExportButtons({ sessionId, baseName }: { sessionId: string; baseName: string }) {
  const [busy, setBusy] = useState(false);
  async function run(kind: "csv" | "xlsx") {
    setBusy(true);
    try {
      const r = await exportSession({ data: { sessionId } });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      const rows = r.rows as unknown as ExportRow[];
      const name = `${baseName.replace(/[^A-Za-z0-9._-]+/g, "_")}-${sessionId.slice(0, 8)}`;
      if (kind === "csv")
        download(`${name}.csv`, buildCsv(rows, r.timeZone), "text/csv;charset=utf-8");
      else
        download(
          `${name}.xlsx`,
          buildXlsx(rows, r.timeZone) as BlobPart,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => run("csv")}
        title="CSV: Excel may reformat long or zero-padded enrollment numbers; use XLSX for exact text"
      >
        <Download className="mr-1 h-4 w-4" />
        CSV
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => run("xlsx")}
        title="XLSX with enrollment stored as text"
      >
        <Download className="mr-1 h-4 w-4" />
        XLSX
      </Button>
    </>
  );
}
