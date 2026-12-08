import Link from "next/link";
import type { TokenRow } from "@hive/database";
import { REASON_TEXT, type IneligibleReason } from "@hive/ranking";
import { shortAddress } from "@hive/shared";
import { big, changeBps, hive, marketCap, pct } from "@/lib/format";
import { Meter, Pill, TokenAvatar } from "./ui";

export function eligibilityText(t: Pick<TokenRow, "eligible" | "reason">): { tone: "on" | "off"; text: string } {
  if (t.eligible === null) return { tone: "off", text: "Not ranked yet" };
  if (t.eligible) return { tone: "on", text: "Eligible" };
  return { tone: "off", text: REASON_TEXT[t.reason as IneligibleReason] ?? "Not eligible" };
}

export function TokenTable({ tokens, compactView = false }: { tokens: TokenRow[]; compactView?: boolean }) {
  return (
    <div className="table-wrap">
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Token</th>
            <th scope="col" className="text-right">Market cap</th>
            {!compactView && <th scope="col" className="text-right">24h</th>}
            <th scope="col" className="text-right">24h volume</th>
            {!compactView && <th scope="col" className="text-right">Liquidity</th>}
            <th scope="col">Bonding</th>
            <th scope="col">Buybacks</th>
          </tr>
        </thead>
        <tbody>
          {tokens.map((t) => {
            const mc = marketCap(t.virtualQuoteReserves, t.virtualTokenReserves);
            const ch = changeBps(t.priceNow, t.price24hAgo);
            const liq = big(t.realQuoteReserves);
            const el = eligibilityText(t);
            return (
              <tr key={t.mint}>
                <td className="num w-12 text-muted">{t.rank ?? "–"}</td>
                <td>
                  <Link href={`/coins/${t.mint}`} className="group inline-flex items-center gap-3">
                    <TokenAvatar image={t.image} symbol={t.symbol} />
                    <span>
                      <span className="block font-medium group-hover:text-honey">
                        {t.name ?? "Unnamed"} <span className="text-muted">${t.symbol ?? "?"}</span>
                      </span>
                      <span className="num block font-mono text-xs text-muted">{shortAddress(t.mint, 5, 5)}</span>
                    </span>
                  </Link>
                </td>
                <td className="num text-right">{mc === null ? "–" : hive(mc)}</td>
                {!compactView && <td className={`num text-right ${ch === null ? "text-muted" : ch < 0 ? "text-danger" : "text-ivory"}`}>{ch === null ? "–" : pct(ch)}</td>}
                <td className="num text-right">{hive(big(t.volume24h) ?? 0n)}</td>
                {!compactView && <td className="num text-right">{liq === null ? "–" : hive(liq)}</td>}
                <td>{t.complete ? <span className="text-sm text-muted">Migrated</span> : <Meter bps={t.bondingProgressBps} label={`Bonding progress for ${t.symbol ?? t.mint}`} />}</td>
                <td>
                  <Pill tone={el.tone}>{el.text}</Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
