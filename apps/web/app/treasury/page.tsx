import type { Metadata } from "next";
import { feeWallet } from "@hive/config";
import { ACTIVITY_LABEL, type ActivityKind } from "@hive/shared";
import { CopyAddress } from "@/components/CopyAddress";
import { SplitBar } from "@/components/SplitBar";
import { Empty, Figures, LoadError, PageHeader, Section, TxLink } from "@/components/ui";
import { getTreasuryTotals, listActivity } from "@/lib/data";
import { env, PROTOCOL } from "@/lib/env";
import { isLive } from "@/lib/server-status";
import { assetLabel, big, compact, sol, TOKEN_DECIMALS, utc } from "@/lib/format";

export const metadata: Metadata = { title: "Treasury" };
export const dynamic = "force-dynamic";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-[#ddd2c0] py-3.5 sm:grid-cols-[14rem_1fr]">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-[0.9375rem]">{children}</dd>
    </div>
  );
}
const NotYet = () => <span className="text-muted">Not deployed yet</span>;

export default async function Treasury() {
  const [totals, vault, activity] = await Promise.all([getTreasuryTotals(), Promise.resolve(null), listActivity({ limit: 50 })]);
  const t = totals.state === "ok" ? totals.data : null;
  const rows = activity.state === "ok" ? activity.data : [];
  const unavailable = totals.state === "error";
  const v = (x: string | undefined) => (unavailable ? "Unavailable" : sol(big(x) ?? 0n));

  return (
    <>
      <PageHeader title="Treasury" lede="Creator fees go to the Hive dev wallet. The dev buys back and burns from it by hand, signing each transaction himself. This is trust-based: the wallet is a normal wallet, and nothing on-chain forces the burns." />
      <div className="shell">
        <Figures
          items={[
            { label: "Lifetime fees collected", value: v(t?.fees) },
            { label: "Lifetime buyback spend", value: v(t?.spent) },
            { label: "Spent on $HIVE", value: v(t?.main) },
            { label: "Spent on paired tokens", value: v(t?.eco) },
          ]}
        />
        <p className="mt-3 max-w-[70ch] text-sm leading-relaxed text-muted">
          The wallet can also hold $HIVE: the {PROTOCOL.treasuryFeeSharePct}% fee share from tokens launched on Hive is paid in $HIVE, because that is what those tokens trade in. It follows the same split, with the $HIVE half burned directly.
          Fees waiting in Pump&apos;s creator vault are claimed when the dev runs a burn. The wallet is also the dev&apos;s own wallet, so its balance is not shown as a treasury figure.
        </p>
      </div>

      <Section title="Allocation"><SplitBar /></Section>

      <Section title="Accounts and roles">
        <dl className="border-t border-[#ddd2c0]">
          <Row label="Fee wallet (dev wallet)">{feeWallet(env) ? <CopyAddress value={feeWallet(env)!} full /> : <NotYet />}</Row>
          <Row label="$HIVE mint">{env.NEXT_PUBLIC_HIVE_MINT ? <CopyAddress value={env.NEXT_PUBLIC_HIVE_MINT} full /> : <span className="text-muted">Not launched yet</span>}</Row>
          <Row label="Buyback and burn">Done by the dev from the fee wallet in his own browser wallet: claim the Pump creator fees, then buy $HIVE and the top paired tokens through Pump or PumpSwap and burn what was bought. No bot holds a key. Nothing on-chain enforces it.</Row>
        </dl>
      </Section>

      <Section title="Treasury transactions">
        {activity.state === "error" ? <LoadError message={activity.message} /> : rows.length === 0 ? (
          <Empty title="No treasury transactions" body="Fee collections, buybacks and burns appear here as they confirm, each linked to Solscan." />
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead><tr><th scope="col">Event</th><th scope="col">Asset</th><th scope="col" className="text-right">Amount</th><th scope="col">Time</th><th scope="col">Transaction</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.kind}-${r.signature}`}>
                    <td>{ACTIVITY_LABEL[r.kind as ActivityKind] ?? r.kind}</td>
                    <td>{assetLabel(r.asset, r.symbol, env.NEXT_PUBLIC_HIVE_MINT)}</td>
                    <td className="num text-right">{r.asset === "SOL" ? sol(big(r.amount) ?? 0n) : compact(big(r.amount) ?? 0n, TOKEN_DECIMALS)}</td>
                    <td className="text-muted">{utc(r.blockTime)}</td>
                    <td><TxLink signature={r.signature} /></td>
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
