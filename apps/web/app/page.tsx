import Link from "next/link";
import { Arrow } from "@/components/Arrow";
import { HeroComb } from "@/components/HeroComb";
import { HomeJourney } from "@/components/HomeJourney";
import { SplitBar } from "@/components/SplitBar";
import { TokenTable } from "@/components/TokenTable";
import { Empty, Figures, LoadError } from "@/components/ui";
import { getStats, listTokens } from "@/lib/data";
import { isLive } from "@/lib/env";
import { big, compact, sol, TOKEN_DECIMALS } from "@/lib/format";

export const revalidate = 30;

const FLOW = ["Creator fees", "Buybacks", "Burns"];

export default async function Home() {
  const [stats, tokens] = await Promise.all([getStats(), listTokens({ sort: "rank", limit: 18 })]);
  const rows = tokens.state === "ok" ? tokens.data : [];
  const s = stats.state === "ok" ? stats.data : null;
  const unavailable = stats.state === "error";
  const fig = (v: string) => (unavailable ? "Unavailable" : v);

  return (
    <>
      <section className="shell flex min-h-[100svh] flex-col pt-[5.25rem]">
        <div className="grid flex-1 items-center gap-6 py-10 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] lg:gap-4">
          <div data-enter>
            <h1 className="display text-[clamp(2.5rem,5.5vw,5.5rem)] leading-[0.98] lg:whitespace-nowrap">
              Independent tokens.
              <br />
              Collective growth.
            </h1>
            <p className="mt-7 max-w-[34ch] text-[clamp(1.125rem,1.7vw,1.625rem)] leading-snug text-ink">Launch into a connected token ecosystem powered by buybacks and burns.</p>
            <div className="mt-10 flex flex-wrap items-center gap-x-10 gap-y-3">
              <Link href="/launch" className="btn btn-primary">
                Launch a token <Arrow />
              </Link>
              <Link href="/explore" className="link-cta">
                Explore the Hive
              </Link>
            </div>
          </div>
          <div className="order-first lg:order-none">
            <HeroComb />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t border-ink py-6">
          <ol className="flex flex-wrap items-center gap-x-[clamp(0.6rem,3.4vw,3.5rem)] gap-y-2 text-[clamp(0.9375rem,1.5vw,1.375rem)] font-semibold tracking-[-0.02em]">
            {FLOW.map((step, i) => (
              <li key={step} className="flex items-center gap-[clamp(0.6rem,3.4vw,3.5rem)]">
                {step}
                {i < FLOW.length - 1 && <Arrow />}
              </li>
            ))}
          </ol>
          <div className="flex items-center gap-8 lg:border-l lg:border-ink lg:py-2 lg:pl-[clamp(2rem,10vw,11rem)]">
            <span className="rounded-[0.3rem] bg-honey px-4 py-2 text-sm font-bold uppercase tracking-[0.08em] text-ink">{isLive ? "Live" : "Prelaunch"}</span>
          </div>
        </div>
      </section>

      <HomeJourney tokens={rows.slice(0, 6).map((t) => ({ mint: t.mint, symbol: t.symbol ?? "?", name: t.name ?? "Unnamed" }))} />

      <div className="relative z-10 border-t border-ink bg-page">
        <section className="shell pb-10 pt-24" aria-labelledby="ledger">
          <div className="grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:items-end">
            <h2 id="ledger" className="display text-[clamp(2.25rem,4.6vw,4rem)] leading-[0.98]">
              The record, as it stands.
            </h2>
            <p className="max-w-[50ch] text-[1.125rem] leading-relaxed text-[#3a362f]">
              {isLive ? "Read from the chain and the index. Every figure links back to transactions on the Activity page." : "$HIVE has not launched, so nothing has happened on-chain. These are real values, and they are zero."}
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
            <Link href="/explore" className="link-cta min-h-0 pb-1 [background-position:0_100%]">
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
          <div className="grid items-end gap-10 border-t border-ink pt-16 lg:grid-cols-[1.3fr_auto]">
            <h2 className="display text-[clamp(2.5rem,5.6vw,5rem)] leading-[0.96]">Add a cell to the comb.</h2>
            <div className="flex flex-wrap items-center gap-x-10 gap-y-3">
              <Link href="/launch" className="btn btn-primary">
                Launch a token <Arrow />
              </Link>
              <Link href="/proof" className="link-cta">
                Verify the protocol
              </Link>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
