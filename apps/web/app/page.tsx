import Link from "next/link";
import { Arrow } from "@/components/Arrow";
import { Network } from "@/components/Network";
import { CellSection } from "@/components/CellSection";
import { FlywheelDiagram, icons } from "@/components/FlywheelDiagram";
import { HiveCluster } from "@/components/HiveCluster";
import { ScrollScene } from "@/components/ScrollScene";
import { Statement } from "@/components/Statement";
import { SplitBar } from "@/components/SplitBar";
import { FeaturedCoins } from "@/components/FeaturedCoins";
import { HiveContract } from "@/components/HiveContract";
import { TokenTable } from "@/components/TokenTable";
import { getStats, getVaultLamports, listTokens } from "@/lib/data";
import { env, PROTOCOL } from "@/lib/env";
import { isLive } from "@/lib/server-status";
import { launchedCoins, unseenLaunched } from "@/lib/featured";
import { sol } from "@/lib/format";

export const revalidate = 30;

export default async function Home() {
  const [stats, tokens, vault] = await Promise.all([getStats(), listTokens({ sort: "rank", limit: 18 }), getVaultLamports()]);
  const rows = tokens.state === "ok" ? tokens.data : [];
  const featured = unseenLaunched(launchedCoins(), rows.map((t) => t.mint));
  const s = stats.state === "ok" ? stats.data : null;
  const down = stats.state === "error";
  const nextCycle = Math.min(3, rows.filter((t) => t.eligible).length);
  const figures = [
    { label: "Paired tokens", value: down ? "n/a" : String(s?.pairedTokens ?? 0) },
    { label: "Treasury", value: vault === null ? (isLive ? "n/a" : sol(0n)) : sol(vault, 2) },
    { label: "Tokens in next cycle", value: down ? "n/a" : String(nextCycle) },
  ];

  return (
    <div className="overflow-x-clip">
      {/* 1. Hero: enters once; zooms out as it scrolls away */}
      <ScrollScene mode="exit" className="relative flex min-h-[100svh] items-center pt-[5.5rem]">
        <div className="pointer-events-none absolute inset-y-0 right-0 hidden w-[60%] lg:block">
          <HiveCluster lean className="absolute bottom-0 right-[-3%] aspect-[1848/1564] h-[86%]" />
        </div>
        <div className="shell relative">
          <HiveCluster className="cluster--inset relative mx-auto mb-3 aspect-[1848/1564] w-[62%] max-w-[13.5rem] lg:hidden" />
          <div className="hero-copy max-w-[52rem] pb-16 lg:pb-10" data-enter>
            <h1 className="display text-[clamp(2.5rem,4.95vw,5.75rem)] leading-[1.02] lg:whitespace-nowrap">
              <span className="line" style={{ ["--l" as string]: 0 }}>
                <span>Independent tokens.</span>
              </span>
              <span className="line" style={{ ["--l" as string]: 1 }}>
                <span>Collective growth.</span>
              </span>
            </h1>
            <p className="lede mt-8 max-w-[30ch] !text-[clamp(1.1875rem,1.95vw,2.125rem)] !leading-[1.25]">Launch into a connected Solana ecosystem powered by buybacks and burns.</p>
            <HiveContract configured={env.NEXT_PUBLIC_HIVE_MINT} />
            <div className="mt-8 flex flex-col gap-3 sm:mt-11 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
              <Link href="/launch" className="btn btn-primary min-h-[4rem] w-full px-10 text-[1.1875rem] sm:w-auto">
                Launch Token <Arrow size={26} />
              </Link>
              <Link href="/explore" className="btn btn-quiet min-h-[4rem] w-full px-10 text-[1.1875rem] sm:w-auto">
                Explore the Hive
              </Link>
            </div>
          </div>
        </div>
      </ScrollScene>

      <Statement lines={["Every trade pays a fee.", "Every fee funds a buyback.", "Every buyback is burned."]} />

      {/* The hive came apart in the hero. Each cell now has a section of its own. */}
      <CellSection cell="hive" side="right" eyebrow="The centre" title="$HIVE holds the comb together.">
        Every token launched here is paired to $HIVE, so it trades against $HIVE instead of SOL. One cell in the middle; every other cell connects to it.
      </CellSection>

      {/* 2. Ecosystem */}
      <ScrollScene mode="enter" className="zoom-in shell grid items-center gap-12 py-[clamp(5rem,12vh,9rem)] lg:min-h-[100svh] lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1fr)]">
        <div className="zoom-in__copy">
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
          {!isLive && <p className="mt-5 max-w-[40ch] text-[0.9375rem] text-muted">Real figures. The index is not recording yet, so these stay at zero.</p>}
          <Link href="/explore" className="btn btn-primary mt-10 min-h-[3.75rem] px-9 text-[1.125rem]">
            Explore the ecosystem <Arrow />
          </Link>
        </div>
        <Network tokens={rows.slice(0, 4).map((t) => ({ mint: t.mint, symbol: t.symbol ?? "?" }))} />
      </ScrollScene>

      {/* 3. The flywheel, one cell at a time */}
      <CellSection cell="trading" side="left" eyebrow="Step 1 · Trading" title="It starts with a trade." icon={icons.trading}>
        People buy and sell $HIVE and the tokens paired to it. Nothing else has to happen for the engine to run.
      </CellSection>
      <CellSection cell="fees" side="right" eyebrow="Step 2 · Creator fees" title="Every trade pays a fee." icon={icons.fees}>
        All of $HIVE&apos;s creator fees, and {PROTOCOL.treasuryFeeSharePct}% of the fees from tokens launched here, are routed to one place.
      </CellSection>
      <CellSection cell="treasury" side="left" eyebrow="Step 3 · Treasury" title="Fees gather in the fee wallet." icon={icons.treasury}>
        The fees land in the Hive dev wallet, a public address. There is no program and no bot: the dev signs each buyback and burn himself, and every one is on-chain.
      </CellSection>
      <CellSection cell="buybacks" side="right" eyebrow="Step 4 · Buybacks" title="The dev buys." icon={icons.buybacks}>
        {PROTOCOL.hiveSharePct}% buys $HIVE. The other {PROTOCOL.ecosystemSharePct}% is split evenly across the top {PROTOCOL.targets} paired tokens, chosen by real buyers and volume.
      </CellSection>
      <CellSection cell="burns" side="left" eyebrow="Step 5 · Burns" title="Then it burns everything it bought." icon={icons.burns}>
        Supply leaves for good, in the same cycle, with a transaction anyone can check.
      </CellSection>

      {/* The five steps close into one loop */}
      <ScrollScene mode="enter" className="flywheel shell grid items-center gap-12 py-[clamp(5rem,12vh,9rem)] lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1fr)]">
        <div className="zoom-in__copy">
          <p className="eyebrow">The mechanism</p>
          <h2 id="mechanism" className="display mt-8 text-[clamp(2.5rem,5vw,5.25rem)] leading-[1.02]">
            And then it starts again.
          </h2>
          <p className="lede mt-8 max-w-[30ch]">Five steps, one loop. It runs on its own for as long as people trade.</p>
          <Link href="/flywheel" className="link-cta mt-10">
            Learn how it works <Arrow />
          </Link>
        </div>
        <FlywheelDiagram />
      </ScrollScene>

      {/* 4. Allocation */}
      <ScrollScene mode="enter" className="wipe-in shell py-[clamp(4rem,10vh,8rem)]">
        <div className="wipe-in__copy">
          <p className="eyebrow">Allocation</p>
          <h2 id="split" className="display mb-12 mt-8 max-w-[18ch] text-[clamp(2.25rem,4.4vw,4.25rem)] leading-[1.03]">
            Half to $HIVE. Half to the top three.
          </h2>
        </div>
        <SplitBar />
      </ScrollScene>

      {(featured.length > 0 || rows.length > 0) && (
        <section id="launched" className="shell py-16" aria-labelledby="in-hive">
          <div>
            <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
              <h2 id="in-hive" className="display text-[clamp(2rem,3.6vw,3.25rem)] leading-tight">
                In the Hive
              </h2>
              <Link href="/explore" className="link-cta !text-base">
                See all tokens <Arrow size={18} />
              </Link>
            </div>
            {featured.length > 0 && <FeaturedCoins coins={featured} />}
            {rows.length > 0 && <div className={featured.length > 0 ? "mt-8" : undefined}><TokenTable tokens={rows.slice(0, 8)} compactView /></div>}
          </div>
        </section>
      )}

      {/* 5. Close */}
      <ScrollScene mode="enter" className="lift-in shell pb-10 pt-[clamp(4rem,10vh,8rem)]">
          <div className="card flex flex-col items-center px-6 py-[clamp(4rem,9vw,7.5rem)] text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/cells/open.webp" alt="" width={536} height={417} loading="lazy" className="cell-in__float mb-8 w-[min(46%,15rem)] drop-shadow-[0_30px_40px_rgba(150,100,30,0.25)]" />
            <h2 className="display max-w-[14ch] text-[clamp(2.5rem,6vw,5.75rem)] leading-[0.98]">One cell is still open.</h2>
            <p className="lede mt-7 max-w-[36ch]">Add your token to the Hive. Paired to $HIVE from its first trade, signed in your own wallet.</p>
            <div className="mt-11 flex flex-wrap items-center justify-center gap-4">
              <Link href="/launch" className="btn btn-primary min-h-[3.75rem] px-9 text-[1.125rem]">
                Launch Token <Arrow />
              </Link>
              <Link href="/proof" className="btn btn-quiet min-h-[3.75rem] px-9 text-[1.125rem]">
                Verify the protocol
              </Link>
            </div>
          </div>
      </ScrollScene>
    </div>
  );
}
