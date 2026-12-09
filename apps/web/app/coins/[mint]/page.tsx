import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { REASON_TEXT, type IneligibleReason } from "@hive/ranking";
import { isBase58Address } from "@hive/shared";
import { CopyAddress } from "@/components/CopyAddress";
import { FeaturedCoins } from "@/components/FeaturedCoins";
import { PriceChart } from "@/components/PriceChart";
import { eligibilityText } from "@/components/TokenTable";
import { Empty, Figures, LoadError, Meter, PageHeader, Pill, Section, TokenAvatar, TxLink } from "@/components/ui";
import { getToken } from "@/lib/data";
import { isLive } from "@/lib/env";
import { launchedCoins } from "@/lib/featured";
import { big, changeBps, compact, hive, marketCap, pct, TOKEN_DECIMALS, utc } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }): Promise<Metadata> {
  const { mint } = await params;
  const known = launchedCoins().find((c) => c.mint === mint);
  return { title: known ? `${known.name} ($${known.symbol})` : `Token ${mint.slice(0, 6)}` };
}

const safeUrl = (u: string | null) => (u && /^https:\/\//i.test(u) ? u : null);

export default async function Coin({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isBase58Address(mint)) notFound();
  const res = await getToken(mint);
  const known = launchedCoins().find((c) => c.mint === mint);
  if (known && (res.state === "prelaunch" || (res.state === "ok" && !res.data))) {
    return (
      <>
        <PageHeader title={`${known.name} ($${known.symbol})`} lede="Launched with Hive. Market figures appear here once the index is recording this coin." />
        <div className="shell pb-16">
          <FeaturedCoins coins={[known]} />
        </div>
      </>
    );
  }

  if (res.state === "prelaunch") {
    return (
      <div className="shell pb-16 pt-36">
        <Empty title="Token pages open at launch" body="Hive is in prelaunch, so no tokens are indexed yet. Once $HIVE is live, this address will show the token if its bonding curve is quoted in $HIVE." action={{ href: "/explore", label: "Back to Explore" }} />
        <p className="mt-6"><CopyAddress value={mint} full /></p>
      </div>
    );
  }
  if (res.state === "error") return <div className="shell pb-16 pt-36"><LoadError message={res.message} /></div>;
  if (!res.data) notFound();

  const { token: t, flywheel, history, transactions, candles } = res.data;
  const mc = marketCap(t.virtualQuoteReserves, t.virtualTokenReserves);
  const ch = changeBps(t.priceNow, t.price24hAgo);
  const el = eligibilityText(t);
  const links = [["Website", safeUrl(t.website)], ["X", safeUrl(t.x)], ["Telegram", safeUrl(t.telegram)]].filter((l): l is [string, string] => !!l[1]);
  // Pump's own page trades the coin in its real quote currency on the curve and on PumpSwap after migration.
  const tradeUrl = `https://pump.fun/coin/${t.mint}`;

  return (
    <>
      <div className="shell flex flex-wrap items-start justify-between gap-6 pb-6 pt-32">
        <div className="flex items-center gap-4">
          <TokenAvatar image={t.image} symbol={t.symbol} size={56} />
          <div>
            <h1 className="display text-[clamp(2.25rem,4.4vw,3.5rem)] leading-none">
              {t.name ?? "Unnamed"} <span className="text-muted">${t.symbol ?? "?"}</span>
            </h1>
            <CopyAddress value={t.mint} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {links.map(([label, href]) => (
            <a key={label} href={href} target="_blank" rel="noreferrer nofollow" className="text-sm text-muted underline hover:text-ink">{label}</a>
          ))}
          <a href={tradeUrl} target="_blank" rel="noreferrer" className="btn btn-primary">Trade on Pump.fun</a>
        </div>
      </div>

      <div className="shell">
        <Figures
          items={[
            { label: "Market cap", value: mc === null ? "Unavailable" : hive(mc) },
            { label: "24h change", value: ch === null ? "No history" : pct(ch) },
            { label: "24h volume", value: hive(big(t.volume24h) ?? 0n) },
            { label: "Liquidity", value: big(t.realQuoteReserves) === null ? "Unavailable" : hive(big(t.realQuoteReserves)!) },
            { label: "Venue", value: t.complete ? "PumpSwap" : "Bonding curve" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 py-4 text-sm">
          <span className="text-muted">Bonding progress</span>
          {t.complete ? <span>Complete, migrated to PumpSwap</span> : <Meter bps={t.bondingProgressBps} label="Bonding progress" />}
          <span className="text-muted">Created {utc(t.createdAt)}</span>
          {t.launchedViaHive && <Pill tone="on">Launched on Hive</Pill>}
        </div>
        <p className="text-sm text-muted">This token trades against $HIVE, not SOL. You need $HIVE in your wallet to buy it.</p>
      </div>

      <Section title="Price">
        <PriceChart candles={candles} />
      </Section>

      <Section title="Flywheel" aside={<Pill tone={el.tone}>{el.text}</Pill>}>
        <Figures
          items={[
            { label: "Current rank", value: t.rank === null ? "Unranked" : `#${t.rank}` },
            { label: "Times selected", value: String(flywheel.selected) },
            { label: "Bought by the protocol", value: compact(big(flywheel.bought) ?? 0n, TOKEN_DECIMALS) },
            { label: "Burned", value: compact(big(flywheel.burned) ?? 0n, TOKEN_DECIMALS) },
            { label: "Treasury spent here", value: hive(big(flywheel.spent) ?? 0n) },
          ]}
        />
        {t.eligible === false && t.reason && (
          <p className="mt-4 text-[0.9375rem] text-muted">
            Why it is not eligible: {REASON_TEXT[t.reason as IneligibleReason] ?? t.reason}. <Link href="/proof#eligibility" className="underline hover:text-ink">Eligibility rules</Link>
          </p>
        )}
        {history.length > 0 && (
          <div className="table-wrap mt-6">
            <table className="ledger">
              <thead><tr><th scope="col">Cycle</th><th scope="col">Rank</th><th scope="col">Status</th><th scope="col">Selected</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.cycleId}>
                    <td className="num">#{h.cycleId}</td>
                    <td className="num">{h.rank ?? "–"}</td>
                    <td>{h.eligible ? "Eligible" : REASON_TEXT[h.reason as IneligibleReason] ?? "Not eligible"}</td>
                    <td>{h.selected ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Buybacks and burns">
        {transactions.length === 0 ? (
          <Empty title="No buybacks yet" body={isLive ? "This token has not been selected in a completed cycle. When it is, each buy and burn is listed here with its transaction." : "Nothing has run yet."} />
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead><tr><th scope="col">Type</th><th scope="col" className="text-right">Tokens</th><th scope="col">Cycle</th><th scope="col">Time</th><th scope="col">Transaction</th></tr></thead>
              <tbody>
                {transactions.map((x) => (
                  <tr key={`${x.kind}-${x.signature}`}>
                    <td>{x.kind === "burn" ? "Burn" : "Buyback"}</td>
                    <td className="num text-right">{compact(big(x.amount) ?? 0n, TOKEN_DECIMALS)}</td>
                    <td className="num">#{x.cycleId}</td>
                    <td className="text-muted">{utc(x.blockTime)}</td>
                    <td><TxLink signature={x.signature} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <p className="shell text-xs text-muted">Holder count is not shown: Hive does not have a reliable source for it yet.</p>
    </>
  );
}
