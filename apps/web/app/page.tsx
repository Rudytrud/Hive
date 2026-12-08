import Link from "next/link";
import { Arrow } from "@/components/Arrow";
import { FlywheelDiagram } from "@/components/FlywheelDiagram";
import { Network } from "@/components/Network";
import { Reveal } from "@/components/Reveal";
import { SplitBar } from "@/components/SplitBar";
import { TokenTable } from "@/components/TokenTable";
import { getStats, getVaultLamports, listTokens } from "@/lib/data";
import { isLive } from "@/lib/env";
import { sol } from "@/lib/format";

export const revalidate = 30;

export default async function Home() {
  const [stats, tokens, vault] = await Promise.all([getStats(), listTokens({ sort: "rank", limit: 18 }), getVaultLamports()]);
  const rows = tokens.state === "ok" ? tokens.data : [];
  const s = stats.state === "ok" ? stats.data : null;
  const down = stats.state === "error";
  const nextCycle = Math.min(3, rows.filter((t) => t.eligible).length);
  const figures = [
    { label: "Paired tokens", value: down ? "n/a" : String(s?.pairedTokens ?? 0) },
    { label: "Treasury", value: vault === null ? (isLive ? "n/a" : sol(0n)) : sol(vault, 1) },
    { label: "Tokens in next cycle", value: down ? "n/a" : String(nextCycle) },
  ];

  return (
    <div className="overflow-x-clip">
      {/* 1. Hero */}
      <section className="relative flex min-h-[100svh] items-center pt-[5.5rem]">
        {/* The artwork bleeds off the right and bottom edges, as in the mockup. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 hidden w-[60%] lg:block" style={{ animation: "art-enter 1400ms cubic-bezier(0.16,1,0.3,1) 150ms both" }}>
          <div className="absolute inset-0" style={{ animation: "art-float 9s ease-in-out infinite" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/hero-cells.jpg" alt="" width={1848} height={1564} fetchPriority="high" className="absolute bottom-0 right-[-3%] h-[86%] w-auto max-w-none [mask-image:linear-gradient(90deg,transparent,#000_24%),linear-gradient(180deg,transparent_4%,#000_22%)] [mask-composite:intersect]" />
          </div>
        </div>

        <div className="shell relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/hero-cells.jpg" alt="" width={1848} height={1564} className="mx-auto mb-2 w-[92%] max-w-[26rem] [mask-image:radial-gradient(closest-side,#000_62%,transparent)] lg:hidden" style={{ animation: "art-enter 1200ms cubic-bezier(0.16,1,0.3,1) both" }} />
          <div className="max-w-[52rem] pb-16 lg:pb-10" data-enter>
            <h1 className="display text-[clamp(2.5rem,4.95vw,5.75rem)] leading-[1.02] lg:whitespace-nowrap">
              Independent tokens.
              <br />
              Collective growth.
            </h1>
            <p className="lede mt-8 max-w-[30ch] !text-[clamp(1.1875rem,1.95vw,2.125rem)] !leading-[1.25]">Launch into a connected Solana ecosystem powered by buybacks and burns.</p>
            <div className="mt-11 flex flex-wrap items-center gap-4">
              <Link href="/launch" className="btn btn-primary min-h-[4rem] px-10 text-[1.1875rem]">
                Launch Token <Arrow size={26} />
              </Link>
              <Link href="/explore" className="btn btn-quiet min-h-[4rem] px-10 text-[1.1875rem]">
                Explore the Hive
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Ecosystem */}
      <section className="shell grid items-center gap-12 py-[clamp(5rem,12vh,9rem)] lg:min-h-[100svh] lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1fr)]" aria-labelledby="ecosystem">
        <Reveal>
          <p className="eyebrow">Ecosystem</p>
          <h2 id="ecosystem" className="display mt-8 text-[clamp(2.75rem,6.2vw,6.5rem)] leading-[0.98]">
            The Hive
          </h2>
          <p className="lede mt-8 max-w-[26ch]">A connected ecosystem of tokens where trading activity powers buybacks and burns across the network.</p>
          <dl className="mt-12 flex flex-wrap gap-y-6">
            {figures.map((f, i) => (
              <div key={f.label} className={`flex flex-col-reverse gap-2 pr-[clamp(1.25rem,3vw,2.5rem)] ${i > 0 ? "border-l border-line pl-[clamp(1.25rem,3vw,2.5rem)]" : ""}`}>
                <dt className="max-w-[9rem] text-[0.8125rem] font-medium uppercase leading-snug tracking-[0.12em] text-muted">{f.label}</dt>
                <dd className="num text-[clamp(1.5rem,2.3vw,2.25rem)] font-bold leading-none tracking-[-0.03em]">{f.value}</dd>
              </div>
            ))}
          </dl>
          {!isLive && <p className="mt-5 max-w-[40ch] text-[0.9375rem] text-muted">Real figures. $HIVE has not launched yet, so they are zero and every cell is open.</p>}
          <Link href="/explore" className="btn btn-primary mt-10 min-h-[3.75rem] px-9 text-[1.125rem]">
            Explore the ecosystem <Arrow />
          </Link>
        </Reveal>
        <Reveal delay={140}>
          <Network tokens={rows.slice(0, 4).map((t) => ({ mint: t.mint, symbol: t.symbol ?? "?" }))} />
        </Reveal>
      </section>

      {/* 3. Mechanism */}
      <section className="shell grid items-center gap-12 py-[clamp(5rem,12vh,9rem)] lg:min-h-[100svh] lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1fr)]" aria-labelledby="mechanism">
        <Reveal>
          <p className="eyebrow">The mechanism</p>
          <h2 id="mechanism" className="display mt-10 text-[clamp(2.5rem,5.4vw,5.5rem)] leading-[1.02]">
            Powered by the flywheel
          </h2>
          <p className="lede mt-9 max-w-[32ch]">Trading activity generates fees, which fuel an automated cycle of buybacks and burns for $HIVE and top ecosystem tokens.</p>
          <Link href="/flywheel" className="link-cta mt-12">
            Learn how it works <Arrow />
          </Link>
        </Reveal>
        <Reveal delay={140}>
          <FlywheelDiagram />
        </Reveal>
      </section>

      {/* 4. Allocation */}
      <section className="shell py-[clamp(4rem,10vh,8rem)]" aria-labelledby="split">
        <Reveal>
          <p className="eyebrow">Allocation</p>
          <h2 id="split" className="display mb-12 mt-8 max-w-[18ch] text-[clamp(2.25rem,4.4vw,4.25rem)] leading-[1.03]">
            Half to $HIVE. Half to the top three.
          </h2>
          <SplitBar />
        </Reveal>
      </section>

      {rows.length > 0 && (
        <section className="shell py-16" aria-labelledby="in-hive">
          <Reveal>
            <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
              <h2 id="in-hive" className="display text-[clamp(2rem,3.6vw,3.25rem)] leading-tight">
                In the Hive
              </h2>
              <Link href="/explore" className="link-cta !text-base">
                See all tokens <Arrow size={18} />
              </Link>
            </div>
            <TokenTable tokens={rows.slice(0, 8)} compactView />
          </Reveal>
        </section>
      )}

      {/* 5. Close */}
      <section className="shell pb-10 pt-[clamp(4rem,10vh,8rem)]">
        <Reveal>
          <div className="card flex flex-col items-center px-6 py-[clamp(4rem,9vw,7.5rem)] text-center">
            <h2 className="display max-w-[14ch] text-[clamp(2.5rem,6vw,5.75rem)] leading-[0.98]">Add your token to the Hive.</h2>
            <p className="lede mt-7 max-w-[36ch]">Paired to $HIVE from its first trade. You sign in your own wallet.</p>
            <div className="mt-11 flex flex-wrap items-center justify-center gap-4">
              <Link href="/launch" className="btn btn-primary min-h-[3.75rem] px-9 text-[1.125rem]">
                Launch Token <Arrow />
              </Link>
              <Link href="/proof" className="btn btn-quiet min-h-[3.75rem] px-9 text-[1.125rem]">
                Verify the protocol
              </Link>
            </div>
          </div>
        </Reveal>
      </section>
    </div>
  );
}
