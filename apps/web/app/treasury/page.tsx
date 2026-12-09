import type { Metadata } from "next";
import { ACTIVITY_LABEL, type ActivityKind } from "@hive/shared";
import { CopyAddress } from "@/components/CopyAddress";
import { SplitBar } from "@/components/SplitBar";
import { Empty, Figures, LoadError, PageHeader, Section, TxLink } from "@/components/ui";
import { getTreasuryTotals, getVaultLamports, listActivity } from "@/lib/data";
import { env, isLive, PROTOCOL } from "@/lib/env";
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
  const [totals, vault, activity] = await Promise.all([getTreasuryTotals(), getVaultLamports(), listActivity({ limit: 50 })]);
  const t = totals.state === "ok" ? totals.data : null;
  const rows = activity.state === "ok" ? activity.data : [];
  const unavailable = totals.state === "error";
  const v = (x: string | undefined) => (unavailable ? "Unavailable" : sol(big(x) ?? 0n));

  return (
    <>
      <PageHeader title="Treasury" lede="A vault owned by the hive-vault program. SOL enters as creator fees and leaves only to buy tokens that are then burned. There is no instruction that withdraws." />
      <div className="shell">
        <Figures
          items={[
            { label: "Vault balance (SOL)", value: vault === null ? (isLive ? "Unavailable" : sol(0n)) : sol(vault) },
            { label: "Lifetime fees collected", value: v(t?.fees) },
            { label: "Lifetime buyback spend", value: v(t?.spent) },
            { label: "Spent on $HIVE", value: v(t?.main) },
            { label: "Spent on paired tokens", value: v(t?.eco) },
          ]}
        />
        <p className="mt-3 max-w-[70ch] text-sm leading-relaxed text-muted">
          The vault can also hold $HIVE: the {PROTOCOL.treasuryFeeSharePct}% fee share from tokens launched on Hive is paid in $HIVE, because that is what those tokens trade in. It follows the same split, with the $HIVE half burned directly.
          Fees waiting in Pump&apos;s creator vault are swept at the start of each cycle and are not counted until they arrive.
        </p>
      </div>

      <Section title="Allocation"><SplitBar /></Section>

      <Section title="Accounts and roles">
        <dl className="border-t border-[#ddd2c0]">
          <Row label="Treasury vault (holds SOL)">{env.NEXT_PUBLIC_TREASURY_PDA ? <CopyAddress value={env.NEXT_PUBLIC_TREASURY_PDA} full /> : <NotYet />}</Row>
          <Row label="Owning program">{env.NEXT_PUBLIC_HIVE_PROGRAM_ID ? <CopyAddress value={env.NEXT_PUBLIC_HIVE_PROGRAM_ID} full /> : <NotYet />}</Row>
          <Row label="$HIVE mint">{env.NEXT_PUBLIC_HIVE_MINT ? <CopyAddress value={env.NEXT_PUBLIC_HIVE_MINT} full /> : <span className="text-muted">Not launched yet</span>}</Row>
          <Row label="Keeper">Can commit targets, buy committed targets through Pump or PumpSwap, and burn. Cannot withdraw or change config.</Row>
          <Row label="Guardian">Can pause instantly. Cannot unpause or move funds.</Row>
          <Row label="Admin">Can propose config changes, which wait {PROTOCOL.timelockHours} hours or more before they apply, and can unpause. Cannot withdraw.</Row>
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
