import { pickString } from "@/lib/search";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Card, Notice } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMe, unwrap } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { PROGRAMMES } from "@/lib/config";
import { formatInZone, type ExportRow } from "@/lib/export";
import { compareExport, type ExportDiff } from "@/lib/export-verify";
import { blockHash, recordHash } from "@/lib/ledger-verify";
import { exportSession } from "@/lib/staff.functions";

export const Route = createFileRoute("/_authenticated/verify")({
  head: () => ({
    meta: [
      { title: "Verify Proofs — ScanMark" },
      {
        name: "description",
        content: "Verify an attendance proof or check an exported CSV against the ledger.",
      },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) =>
    pickString(s, "hash", (v) => /^[0-9a-f]{64}$/i.test(v)),
  component: VerifyPage,
});

type RecordResult = {
  valid: boolean;
  found: boolean;
  message?: string;
  checks?: Record<string, boolean>;
  record?: {
    student_name: string;
    enrollment_no: string;
    marked_at: string;
    canonical_marked_at: string;
    session_id: string;
    block_no: number;
    prev_hash: string;
    record_hash: string;
    ledger_index: number;
    block_hash: string;
    subject_code: string;
  };
};

const CHECK_LABELS: Record<string, string> = {
  record_hash: "Record hash recomputes from its inputs",
  prev_link: "Links to the previous attendance record",
  ledger_payload: "Ledger block payload matches this record",
  payload_hash: "Ledger payload hash recomputes",
  block_hash: "Ledger block hash recomputes",
};

function VerifyPage() {
  const search = Route.useSearch();
  const me = useMe();
  const isStaff = (me.data?.roles ?? []).some((r) => r !== "student");
  return (
    <AppShell title="Verify">
      <div className="grid gap-6 lg:grid-cols-2">
        <RecordVerify initial={search.hash} />
        {isStaff && <CsvVerify />}
      </div>
    </AppShell>
  );
}

type BlockResult = {
  valid: boolean;
  found: boolean;
  message?: string;
  checks?: Record<string, boolean>;
  block?: {
    block_index: number;
    block_type: string;
    ts: string;
    signer_role: string;
    block_hash: string;
    previous_hash: string;
    payload_hash: string;
    is_latest: boolean;
  };
  record_hash?: string | null;
};

const BLOCK_CHECK_LABELS: Record<string, string> = {
  payload_hash: "Block payload hash recomputes",
  block_hash: "Block hash recomputes from its contents",
  prev_link: "Links to the previous ledger block",
  next_link: "The next ledger block links back to it",
  attendance_record: "The attendance record it anchors still matches",
};

function RecordVerify({ initial }: { initial: string | undefined }) {
  const tz = useSettings().data?.institution_timezone ?? "Asia/Kolkata";
  const [hash, setHash] = useState(initial ?? "");
  const [res, setRes] = useState<RecordResult | null>(null);
  const [block, setBlock] = useState<BlockResult | null>(null);
  const [browserOk, setBrowserOk] = useState<boolean | null>(null);

  async function run(h = hash) {
    setRes(null);
    setBlock(null);
    setBrowserOk(null);
    const value = h.trim().toLowerCase();
    // 1) An attendance record hash?
    const { data, error } = await supabase.rpc("verify_record", { _record_hash: value });
    if (error) {
      setRes({ valid: false, found: false, message: error.message });
      return;
    }
    const r = data as unknown as RecordResult;
    if (r.found) {
      setRes(r);
      if (r.record) {
        // Independent recomputation in this browser from the stored canonical inputs.
        const again = await recordHash(
          r.record.block_no,
          r.record.prev_hash,
          r.record.session_id,
          r.record.enrollment_no,
          r.record.canonical_marked_at,
        );
        setBrowserOk(again === r.record.record_hash);
      }
      return;
    }
    // 2) Otherwise a ledger block hash?
    const { data: bd, error: be } = await supabase.rpc("verify_block", { _block_hash: value });
    if (be) {
      setRes({ valid: false, found: false, message: be.message });
      return;
    }
    const b = bd as unknown as BlockResult;
    if (!b.found) {
      setRes({
        valid: false,
        found: false,
        message: "No attendance record or ledger block with this hash is visible to you.",
      });
      return;
    }
    setBlock(b);
    if (b.block) {
      const again = await blockHash(
        b.block.block_index,
        b.block.ts,
        b.block.block_type,
        b.block.payload_hash,
        b.block.previous_hash,
      );
      setBrowserOk(again === b.block.block_hash);
    }
  }
  useEffect(() => {
    if (initial) run(initial);
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Card title="Verify an attendance proof">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
        className="space-y-2"
      >
        <Label htmlFor="h">Record hash or block hash</Label>
        <p className="text-xs text-muted-foreground">
          Paste a <b>Record hash</b> (student receipt, or the &quot;Record Hash&quot; column of the
          CSV export) to verify one attendance record, or a <b>Block hash</b> (Ledger page) to
          verify one ledger block.
        </p>
        <div className="flex gap-2">
          <Input
            id="h"
            className="font-mono text-xs"
            required
            pattern="[0-9a-fA-F]{64}"
            value={hash}
            onChange={(e) => setHash(e.target.value)}
            placeholder="64 hex characters"
          />
          <Button>Verify</Button>
        </div>
      </form>
      {res && (
        <div className="mt-4 space-y-3">
          {!res.found ? (
            <Notice tone="error">
              {res.message ?? "Not found."} Students can verify only their own records; faculty only
              records from their own sessions.
            </Notice>
          ) : res.valid ? (
            <Notice tone="success">
              <ShieldCheck className="mr-1 inline h-4 w-4" />
              Attendance record is valid.
            </Notice>
          ) : (
            <Notice tone="error">
              <ShieldAlert className="mr-1 inline h-4 w-4" />
              Proof is NOT valid — the record or its ledger block does not match.
            </Notice>
          )}
          {res.checks && (
            <ul className="space-y-1 text-sm">
              {Object.entries(res.checks).map(([k, v]) => (
                <li key={k} className={v ? "text-primary" : "text-destructive"}>
                  {v ? "✓" : "✗"} {CHECK_LABELS[k] ?? k}
                </li>
              ))}
              {browserOk !== null && (
                <li className={browserOk ? "text-primary" : "text-destructive"}>
                  {browserOk ? "✓" : "✗"} Record hash recomputed independently in this browser
                </li>
              )}
            </ul>
          )}
          {res.record && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Student</dt>
              <dd>
                {res.record.student_name}{" "}
                <span className="font-mono">{res.record.enrollment_no}</span>
              </dd>
              <dt className="text-muted-foreground">Subject</dt>
              <dd>{res.record.subject_code}</dd>
              <dt className="text-muted-foreground">Marked</dt>
              <dd>
                {formatInZone(res.record.marked_at, tz)} ({tz})
                <div className="font-mono text-xs text-muted-foreground">
                  {res.record.canonical_marked_at}
                </div>
              </dd>
              <dt className="text-muted-foreground">Ledger</dt>
              <dd className="font-mono text-xs break-all">
                #{res.record.ledger_index} · {res.record.block_hash}
              </dd>
            </dl>
          )}
        </div>
      )}
      {block?.block && (
        <div className="mt-4 space-y-3">
          {block.valid ? (
            <Notice tone="success">
              <ShieldCheck className="mr-1 inline h-4 w-4" />
              Ledger block #{block.block.block_index} is valid.
            </Notice>
          ) : (
            <Notice tone="error">
              <ShieldAlert className="mr-1 inline h-4 w-4" />
              Ledger block #{block.block.block_index} is NOT valid — its contents or links do not
              match.
            </Notice>
          )}
          <ul className="space-y-1 text-sm">
            {Object.entries(block.checks ?? {}).map(([k, v]) => (
              <li key={k} className={v ? "text-primary" : "text-destructive"}>
                {v ? "✓" : "✗"} {BLOCK_CHECK_LABELS[k] ?? k}
                {k === "next_link" && block.block!.is_latest ? " (latest block)" : ""}
              </li>
            ))}
            {browserOk !== null && (
              <li className={browserOk ? "text-primary" : "text-destructive"}>
                {browserOk ? "✓" : "✗"} Block hash recomputed independently in this browser
              </li>
            )}
          </ul>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Block</dt>
            <dd>
              #{block.block.block_index} · {block.block.block_type.replace(/_/g, " ")} · signed by{" "}
              {block.block.signer_role}
            </dd>
            <dt className="text-muted-foreground">Time</dt>
            <dd>
              {formatInZone(block.block.ts, tz)} ({tz})
            </dd>
            <dt className="text-muted-foreground">Previous</dt>
            <dd className="font-mono text-xs break-all">{block.block.previous_hash}</dd>
          </dl>
          {block.record_hash && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setHash(block.record_hash!);
                run(block.record_hash!);
              }}
            >
              Verify the attendance record in this block
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function CsvVerify() {
  const [sessionId, setSessionId] = useState("");
  const [courseFilter, setCourseFilter] = useState("all");
  const [diff, setDiff] = useState<ExportDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sessions = useQuery({
    queryKey: ["session-summaries"],
    queryFn: async () => unwrap(await supabase.rpc("session_summaries", {})),
  });
  const tz = useSettings().data?.institution_timezone ?? "Asia/Kolkata";

  async function check(file: File) {
    setError(null);
    setDiff(null);
    if (!sessionId) {
      setError("Choose the session this export belongs to.");
      return;
    }
    const r = await exportSession({ data: { sessionId } });
    if (!r.ok) {
      setError(r.message);
      return;
    }
    const allRows = r.rows as unknown as ExportRow[];
    const scoped =
      courseFilter === "all"
        ? allRows
        : allRows.filter((row) => (row.student_course ?? "") === courseFilter);
    setDiff(compareExport(await file.text(), scoped, r.timeZone));
  }

  return (
    <Card title="Verify an exported CSV">
      <p className="text-sm text-muted-foreground">
        Checks one session's export against the saved records: altered fields, missing rows and
        extra rows are reported.
      </p>
      <div className="mt-3 space-y-3">
        <div className="space-y-1">
          <Label htmlFor="sess">Session (verification scope)</Label>
          <select
            id="sess"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value)}
          >
            <option value="">Select a session…</option>
            {sessions.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.subject_code} · {formatInZone(s.started_at, tz)} · {s.status}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="csv-course">Course filter (for per-course CSV exports)</Label>
          <select
            id="csv-course"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            value={courseFilter}
            onChange={(e) => setCourseFilter(e.target.value)}
          >
            <option value="all">All courses in session</option>
            {PROGRAMMES.map((p) => (
              <option key={p.code} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <Input
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) check(f);
            e.target.value = "";
          }}
        />
      </div>
      {error && (
        <div className="mt-3">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      {diff && (
        <div className="mt-4 space-y-2 text-sm">
          {!diff.headerOk ? (
            <Notice tone="error">Unrecognised CSV format. {diff.headerProblem}</Notice>
          ) : (
            <>
              <Notice
                tone={
                  diff.altered.length || diff.missing.length || diff.extra.length
                    ? "error"
                    : "success"
                }
              >
                {diff.matched} rows match · {new Set(diff.altered.map((a) => a.recordHash)).size}{" "}
                altered · {diff.missing.length} missing · {diff.extra.length} extra
              </Notice>
              {diff.altered.slice(0, 30).map((a, i) => (
                <div key={i} className="text-destructive">
                  Line {a.line}: {a.field} is "{a.csv}", saved record says "{a.expected}"
                </div>
              ))}
              {diff.missing.map((m) => (
                <div key={m.recordHash} className="text-destructive">
                  Missing: {m.studentName} ({m.enrollmentNo})
                </div>
              ))}
              {diff.extra.map((x, i) => (
                <div key={i} className="text-destructive">
                  Line {x.line}: {x.reason}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </Card>
  );
}
