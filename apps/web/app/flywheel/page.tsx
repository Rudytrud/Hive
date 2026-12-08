import type { Metadata } from "next";
import Link from "next/link";
import type { CycleState } from "@hive/shared";
import { SplitBar } from "@/components/SplitBar";
import { TokenTable } from "@/components/TokenTable";
import { Empty, Figures, LoadError, PageHeader, Section, TxLink } from "@/components/ui";
import { Wheel } from "@/components/Wheel";
import { getVaultLamports, listCycles, listTokens } from "@/lib/data";
import { isLive, status } from "@/lib/env";
import { big, sol, utc } from "@/lib/format";

export const metadata: Metadata = { title: "Flywheel" };
export const dynamic = "force-dynamic";

export default async function Flywheel() {
  const [cycles, tokens, vault] = await Promise.all([listCycles(25), listTokens({ sort: "rank", eligibility: "eligible", limit: 50 }), getVaultLamports()]);
  const list = cycles.state === "ok" ? cycles.data : [];
  const eligible = tokens.state === "ok" ? tokens.data : [];
  const current = list.find((c) => !c.finalizedAt) ?? null;
  const state: CycleState | "not_started" = !isLive ? "not_started" : (current?.state as CycleState) ?? "accumulating";
  const done = list.filter((c) => c.finalizedAt);

  return (
    <>
      <PageHeader title="Flywheel" lede="The engine that turns creator fees into burns. This page shows the state it is in right now and every cycle it has finished." />
      <div className="shell grid items-center gap-10 border-y border-line py-10 lg:grid-cols-[auto_1fr]">
        <div className="mx-auto"><Wheel state={state} /></div>
        <div>
          <Figures
            items={[
              { label: "Vault balance", value: vault === null ? (isLive ? "Unavailable" : sol(0n)) : sol(vault) },
              { label: "Eligible tokens", value: String(eligible.length) },
              { label: "Cycles completed", value: String(done.length) },
            ]}
          />
          <h2 className="mt-8 text-base font-semibold">{isLive ? "What starts the next cycle" : "What has to happen before the first cycle"}</h2>
          {isLive ? (
            <ul className="mt-3 grid gap-2 text-[0.9375rem] leading-relaxed text-muted">
              <li>The vault holds at least the minimum balance set in the on-chain config.</li>
              <li>The minimum time since the last cycle has passed.</li>
              <li>The protocol is not paused and no cycle is already open.</li>
            </ul>
          ) : (
            <ul className="mt-3 grid gap-2 text-[0.9375rem] leading-relaxed text-muted">
              {status.blockers.map((b) => <li key={b}>{b}</li>)}
            </ul>
          )}
          {current?.failure && <p role="alert" className="mt-4 text-[0.9375rem] text-danger">Last attempt failed: {current.failure}. The keeper retries from the step that failed; nothing is sent twice.</p>}
        </div>
      </div>

      <Section title="Allocation"><SplitBar /></Section>

      <Section title="Top eligible tokens" aside={<Link href="/proof#ranking" className="underline hover:text-ivory">Ranking method</Link>}>
        {tokens.state === "error" ? <LoadError message={tokens.message} /> : eligible.length === 0 ? (
          <Empty title="No token is eligible yet" body="A token becomes eligible when it is paired directly to $HIVE, is old enough, and has enough real buyers. The top three by score are bought each cycle." />
        ) : <TokenTable tokens={eligible.slice(0, 3)} compactView />}
      </Section>

      <Section title="Completed cycles">
        {cycles.state === "error" ? <LoadError message={cycles.message} /> : done.length === 0 ? (
          <Empty title="No cycle has run" body="Each finished cycle is listed here with its budget, the tokens it bought, the transactions, and a snapshot you can re-rank yourself." action={{ href: "/proof", label: "How to verify a cycle" }} />
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead><tr><th scope="col">Cycle</th><th scope="col">Finished</th><th scope="col" className="text-right">Spent</th><th scope="col">Targets</th><th scope="col">Commit</th><th scope="col">Snapshot</th></tr></thead>
              <tbody>
                {done.map((c) => (
                  <tr key={c.id}>
                    <td className="num">#{c.id}</td>
                    <td className="text-muted">{utc(c.finalizedAt!)}</td>
                    <td className="num text-right">{sol(big(c.spentLamports) ?? 0n)}</td>
                    <td className="num">{c.targets?.length ?? 0}</td>
                    <td>{c.commitSignature ? <TxLink signature={c.commitSignature} /> : "–"}</td>
                    <td><a className="underline hover:text-honey" href={`/api/snapshots/${c.id}`}>Download JSON</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
