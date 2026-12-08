import Link from "next/link";
import { HoneycombHero } from "@/components/HoneycombHero";
import { Mechanism } from "@/components/Mechanism";
import { TokenTable } from "@/components/TokenTable";
import { Empty, Figures, LoadError, Section } from "@/components/ui";
import { getStats, listTokens } from "@/lib/data";
import { isLive } from "@/lib/env";
import { big, compact, sol, TOKEN_DECIMALS } from "@/lib/format";

export const revalidate = 30;

export default async function Home() {
  const [stats, tokens] = await Promise.all([getStats(), listTokens({ sort: "rank", limit: 18 })]);
  const rows = tokens.state === "ok" ? tokens.data : [];
  const cells = rows.map((t) => ({ mint: t.mint, symbol: t.symbol ?? "?", name: t.name ?? "Unnamed" }));
  const s = stats.state === "ok" ? stats.data : null;
  const unavailable = stats.state === "error";
  const fig = (v: string) => (unavailable ? "Unavailable" : v);

  return (
    <>
      <section className="shell grid items-center gap-8 pb-14 pt-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-4 lg:pb-20 lg:pt-16">
        <div className="max-w-xl">
          <h1 className="text-[clamp(2.125rem,4.4vw,3.5rem)] font-semibold leading-[1.04] lg:whitespace-nowrap tracking-[-0.035em]">
            Independent tokens.
            <br />
            Collective growth.
          </h1>
          <p className="mt-6 max-w-[46ch] text-lg leading-relaxed text-muted">
            Launch tokens into a connected Solana ecosystem powered by an automated buyback-and-burn engine.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link href="/launch" className="btn btn-primary">
              Launch a Token
            </Link>
            <Link href="/explore" className="btn btn-quiet">
              Explore the Hive
            </Link>
          </div>
        </div>
        <HoneycombHero cells={cells} />
      </section>

      <section className="shell" aria-label="Protocol statistics">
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
        {!isLive && <p className="mt-3 text-sm text-muted">These are real values. Nothing has happened on-chain yet, so they are zero.</p>}
      </section>

      <section className="shell py-20 lg:py-28">
        <h2 className="max-w-[22ch] text-[clamp(1.5rem,2.6vw,2.125rem)] font-semibold leading-[1.12]">How fees become burns</h2>
        <p className="mb-12 mt-3 max-w-[58ch] text-base leading-relaxed text-muted">
          Six stages, run by a program and a keeper that can only buy the tokens committed on-chain and burn what it bought.
        </p>
        <Mechanism />
      </section>

      <Section title="In the Hive" aside={<Link href="/explore" className="underline hover:text-ivory">See all tokens</Link>}>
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
      </Section>
    </>
  );
}
