import { createFileRoute } from "@tanstack/react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Card, Notice } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { useSettings } from "@/lib/settings";
import { formatInZone } from "@/lib/export";
import { verifyBlocks, type ChainResult, type LedgerBlock } from "@/lib/ledger-verify";

export const Route = createFileRoute("/_authenticated/ledger")({
  head: () => ({
    meta: [
      { title: "Ledger Explorer — ScanMark" },
      {
        name: "description",
        content: "Browse and verify the SHA-256 hash-chained attendance audit ledger.",
      },
    ],
  }),
  component: Ledger,
});

const PAGE = 50;

function Ledger() {
  const tz = useSettings().data?.institution_timezone ?? "Asia/Kolkata";
  const [server, setServer] = useState<{
    valid: boolean;
    checked: number;
    first_broken_index: number | null;
    reason: string | null;
  } | null>(null);
  const [local, setLocal] = useState<ChainResult | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const pages = useInfiniteQuery({
    queryKey: ["ledger"],
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const args: { _limit: number; _before?: number } = { _limit: PAGE };
      if (pageParam !== null) args._before = pageParam;
      const { data, error } = await supabase.rpc("ledger_explorer", args);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    getNextPageParam: (last) =>
      last.length === PAGE ? last[last.length - 1]!.block_index : undefined,
  });
  const blocks = pages.data?.pages.flat() ?? [];

  async function verifyServer() {
    setBusy(true);
    const { data, error } = await supabase.rpc("verify_chain");
    setBusy(false);
    if (error) {
      setServer({ valid: false, checked: 0, first_broken_index: null, reason: error.message });
      return;
    }
    setServer(data?.[0] ?? null);
  }

  async function verifyLocal() {
    const asc = [...blocks].reverse() as unknown as LedgerBlock[];
    if (asc.length === 0) return;
    setLocal(await verifyBlocks(asc, asc[0]!.previous_hash));
  }

  return (
    <AppShell title="Ledger explorer">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Every check-in and session decision is a block whose hash covers its index, timestamp,
          type, payload hash and the previous block's hash. Recomputing the chain exposes any
          edited, missing or reordered block. This is a tamper-evident audit chain kept in the
          database, not an independently operated blockchain. Payloads and signer identities are
          shown only to the dean.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={verifyServer} disabled={busy}>
            Verify entire chain (server)
          </Button>
          <Button variant="outline" onClick={verifyLocal} disabled={blocks.length === 0}>
            Re-check loaded blocks in this browser
          </Button>
        </div>
        {server &&
          (server.valid ? (
            <Notice tone="success">
              <ShieldCheck className="mr-1 inline h-4 w-4" />
              Chain valid: {server.checked} blocks recomputed.
            </Notice>
          ) : (
            <Notice tone="error">
              <ShieldAlert className="mr-1 inline h-4 w-4" />
              Chain BROKEN
              {server.first_broken_index !== null
                ? ` at block #${server.first_broken_index}`
                : ""}: {server.reason}
            </Notice>
          ))}
        {local &&
          (local.valid ? (
            <Notice tone="success">
              Browser re-check: {local.checked} loaded blocks link correctly
              {blocks.some((b) => b.payload === null)
                ? " (payload hashes taken as given — payloads hidden for your role)"
                : ""}
              .
            </Notice>
          ) : (
            <Notice tone="error">
              Browser re-check failed at block #{local.firstBrokenIndex}: {local.reason}
            </Notice>
          ))}
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2">#</th>
                  <th>Type</th>
                  <th>Time ({tz})</th>
                  <th>Signer</th>
                  <th>Block hash</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {blocks.map((b) => (
                  <Fragment key={b.block_index}>
                    <tr
                      className="cursor-pointer hover:bg-muted/50"
                      onClick={() => setOpen(open === b.block_index ? null : b.block_index)}
                    >
                      <td className="py-2 font-mono">{b.block_index}</td>
                      <td>{b.block_type.replace(/_/g, " ")}</td>
                      <td className="whitespace-nowrap">{formatInZone(b.ts, tz)}</td>
                      <td className="capitalize">{b.signer_role}</td>
                      <td className="font-mono text-xs">{b.block_hash.slice(0, 16)}…</td>
                    </tr>
                    {open === b.block_index && (
                      <tr>
                        <td colSpan={5} className="bg-muted/40 p-3">
                          <div className="space-y-1 break-all font-mono text-[11px]">
                            <div>block_hash {b.block_hash}</div>
                            <div>previous_hash {b.previous_hash}</div>
                            <div>payload_hash {b.payload_hash}</div>
                            <div>timestamp {b.ts}</div>
                            {b.payload !== null && (
                              <pre className="mt-2 whitespace-pre-wrap">
                                {JSON.stringify(b.payload, null, 2)}
                              </pre>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {pages.hasNextPage && (
            <Button
              className="mt-3"
              variant="outline"
              size="sm"
              onClick={() => pages.fetchNextPage()}
              disabled={pages.isFetchingNextPage}
            >
              Load older blocks
            </Button>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
