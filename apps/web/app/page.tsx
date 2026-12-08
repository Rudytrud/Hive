import Link from "next/link";
import { HomeJourney } from "@/components/HomeJourney";
import { SplitBar } from "@/components/SplitBar";
import { TokenTable } from "@/components/TokenTable";
import { Empty, Figures, LoadError } from "@/components/ui";
import { getStats, listTokens } from "@/lib/data";
import { isLive } from "@/lib/env";
import { big, compact, sol, TOKEN_DECIMALS } from "@/lib/format";

export const revalidate = 30;

export default async function Home() {
  const [stats, tokens] = await Promise.all([getStats(), listTokens({ sort: "rank", limit: 18 })]);
  const rows = tokens.state === "ok" ? tokens.data : [];
  const s = stats.state === "ok" ? stats.data : null;
  const unavailable = stats.state === "error";
  const fig = (v: string) => (unavailable ? "Unavailable" : v);

  return (
    <>
      <HomeJourney tokens={rows.slice(0, 6).map((t) => ({ mint: t.mint, symbol: t.symbol ?? "?", name: t.name ?? "Unnamed" }))} live={isLive} />

      {/* Solid ground from here: the scene ends and the record begins. */}
      <div className="relative z-10 bg-carbon">
        <section className="shell pb-10 pt-28" aria-labelledby="ledger">
          <div className="grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:items-end">
            <h2 id="ledger" className="display text-[clamp(2.25rem,4.6vw,3.75rem)] leading-[1.02]">
              The record, as it stands.
            </h2>
            <p className="max-w-[52ch] text-[1.0625rem] leading-relaxed text-[#b9b6ae]">
              {isLive
                ? "Read from the chain and the index. Every figure links back to transactions on the Activity page."
                : "$HIVE has not launched, so nothing has happened on-chain. These are real values, and they are zero."}
            </p>
          </div>
          <div className="mt-12">
            <Figures
              items={[
                { label: "Tokens in the Hive", value: fig(String(s?.pairedTokens ?? 0)) },
                { label: "Creator fees collected", value: fig(sol(big(s?.feesCollectedLamports) ?? 0n)) },
                { label: "Treasury spent", value: fig(sol(big(s?.spentLamports) ?? 0n)) },
                { label: "$HIVE burned", value: fig(compact(big(s?.hiveBurned) ?? 0n, TOKEN_DECIMALS)) },
                { label: "Paired tokens burned", value: fig(compact(big(s?.ecosystemBurned) ?? 0n, TOKEN_DECIMALS)) },
                { label: "Cycles completed", value: fig(String(s?.cycles ?? 0)) },
              ]}
            />
          </div>
        </section>

        <section className="shell py-20" aria-labelledby="split">
          <h2 id="split" className="display mb-8 text-[clamp(1.875rem,3.4vw,2.75rem)] leading-tight">
            Where each cycle&apos;s budget goes.
          </h2>
          <SplitBar />
        </section>

        <section className="shell py-16" aria-labelledby="in-hive">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <h2 id="in-hive" className="display text-[clamp(1.875rem,3.4vw,2.75rem)] leading-tight">
              In the Hive.
            </h2>
            <Link href="/explore" className="text-sm text-[#b9b6ae] underline hover:text-ivory">
              See all tokens
            </Link>
          </div>
          {tokens.state === "error" ? (
            <LoadError message={tokens.message} />
          ) : rows.length === 0 ? (
            <Empty
              title="No tokens are paired to $HIVE yet"
              body={isLive ? "Be the first. A token launched here trades against $HIVE from its first block." : "Paired tokens appear here once $HIVE launches and token creation opens."}
              action={{ href: "/launch", label: isLive ? "Launch a token" : "See how launching will work" }}
            />
          ) : (
            <TokenTable tokens={rows.slice(0, 8)} compactView />
          )}
        </section>

        <section className="shell py-24">
          <div className="grid items-end gap-10 border-t border-line pt-16 lg:grid-cols-[1.3fr_auto]">
            <h2 className="display text-[clamp(2.5rem,5.6vw,4.75rem)] leading-[0.98]">
              Add a cell <em>to the comb.</em>
            </h2>
            <div className="flex flex-wrap gap-3">
              <Link href="/launch" className="btn btn-primary">
                Launch a Token
              </Link>
              <Link href="/proof" className="btn btn-ghost">
                Verify the protocol
              </Link>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
