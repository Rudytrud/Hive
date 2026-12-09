import type { Metadata } from "next";
import { ACTIVITY_LABEL, isBase58Address, type ActivityKind } from "@hive/shared";
import { Empty, LoadError, PageHeader, TxLink } from "@/components/ui";
import { listActivity } from "@/lib/data";
import { env, isLive } from "@/lib/env";
import { assetLabel, big, compact, sol, TOKEN_DECIMALS, utc } from "@/lib/format";

export const metadata: Metadata = { title: "Activity" };
export const dynamic = "force-dynamic";
const KINDS = Object.keys(ACTIVITY_LABEL) as ActivityKind[];

export default async function Activity({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const kind = KINDS.find((k) => k === sp.type);
  const token = (sp.token ?? "").trim();
  const tokenValid = token === "" || isBase58Address(token);
  const res = await listActivity({ kind, mint: token && tokenValid ? token : undefined, limit: 200 });
  const rows = res.state === "ok" ? res.data : [];

  return (
    <>
      <PageHeader title="Activity" lede="Everything the protocol does on-chain, newest first: fee collections, ranking commitments, buybacks, burns, finished cycles, config changes and pauses." />
      <div className="shell">
        <form method="get" className="grid gap-3 border-y border-line py-4 md:grid-cols-[14rem_1fr_auto]">
          <label className="sr-only" htmlFor="type">Event type</label>
          <select id="type" name="type" defaultValue={kind ?? ""} className="field">
            <option value="">All events</option>
            {KINDS.map((k) => <option key={k} value={k}>{ACTIVITY_LABEL[k]}</option>)}
          </select>
          <div>
            <label className="sr-only" htmlFor="token">Token mint address</label>
            <input id="token" name="token" defaultValue={token} placeholder="Filter by token mint address" className="field" aria-invalid={!tokenValid} aria-describedby={tokenValid ? undefined : "token-err"} autoComplete="off" spellCheck={false} />
            {!tokenValid && <p id="token-err" className="mt-1.5 text-sm text-danger">That is not a Solana address. Paste the full mint address.</p>}
          </div>
          <button type="submit" className="btn btn-quiet">Apply</button>
        </form>
        <div className="py-6">
          {res.state === "error" ? <LoadError message={res.message} /> : rows.length === 0 ? (
            kind || token ? (
              <Empty title="No events match" body="No activity fits that filter." action={{ href: "/activity", label: "Clear filters" }} />
            ) : (
              <Empty title="No activity yet" body={isLive ? "The first event appears when the keeper collects fees or commits a ranking." : "Hive is in prelaunch. The feed starts with the first fee collection after $HIVE launches."} />
            )
          ) : (
            <div className="table-wrap">
              <table className="ledger">
                <thead><tr><th scope="col">Event</th><th scope="col">Token</th><th scope="col" className="text-right">Amount</th><th scope="col">Cycle</th><th scope="col">Time</th><th scope="col">Status</th><th scope="col">Transaction</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.kind}-${r.signature}`}>
                      <td>{ACTIVITY_LABEL[r.kind as ActivityKind] ?? r.kind}</td>
                      <td>{assetLabel(r.asset, r.symbol, env.NEXT_PUBLIC_HIVE_MINT)}</td>
                      <td className="num text-right">{r.asset === "SOL" ? sol(big(r.amount) ?? 0n) : compact(big(r.amount) ?? 0n, TOKEN_DECIMALS)}</td>
                      <td className="num">{r.cycleId === null ? "–" : `#${r.cycleId}`}</td>
                      <td className="text-muted">{utc(r.blockTime)}</td>
                      <td className="capitalize text-muted">{r.confirmation}</td>
                      <td><TxLink signature={r.signature} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
