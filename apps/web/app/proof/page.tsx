import type { Metadata } from "next";
import { feeWallet } from "@hive/config";
import Link from "next/link";
import { DEFAULT_RANKING_CONFIG, REASON_TEXT, STRATEGY_ID } from "@hive/ranking";
import { CopyAddress } from "@/components/CopyAddress";
import { SplitBar } from "@/components/SplitBar";
import { PageHeader } from "@/components/ui";
import { env, PROTOCOL } from "@/lib/env";
import { compact, TOKEN_DECIMALS } from "@/lib/format";

export const metadata: Metadata = { title: "Proof" };

function Block({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="grid scroll-mt-24 gap-4 border-t border-line py-10 lg:grid-cols-[16rem_1fr] lg:gap-12">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="min-w-0 max-w-[70ch] space-y-4 [overflow-wrap:anywhere] text-[0.9375rem] leading-relaxed text-[#3a362f] [&_a]:underline [&_code]:font-mono [&_code]:text-[0.8125rem] [&_code]:text-honey [&_li]:ml-5 [&_li]:list-disc [&_li]:pl-1">{children}</div>
    </section>
  );
}
const Addr = ({ v, missing }: { v?: string; missing: string }) => (v ? <CopyAddress value={v} full /> : <span className="text-muted">{missing}</span>);
const gh = env.NEXT_PUBLIC_GITHUB_URL;

export default function Proof() {
  const c = DEFAULT_RANKING_CONFIG;
  return (
    <>
      <PageHeader title="Proof" lede="What Hive claims, where each claim lives on-chain, and how to check it yourself without trusting this website." />
      <div className="shell">
        <nav aria-label="On this page" className="flex flex-wrap gap-x-6 gap-y-2 pb-8 text-sm text-muted">
          {[["addresses", "Addresses"], ["permissions", "Permissions"], ["allocation", "Allocation"], ["eligibility", "Eligibility"], ["ranking", "Ranking"], ["cycles", "Cycles"], ["verify", "Verify a cycle"], ["audit", "Audit status"], ["limits", "Known limits"]].map(([id, label]) => (
            <a key={id} href={`#${id}`} className="underline hover:text-ink">{label}</a>
          ))}
        </nav>

        <Block id="addresses" title="Addresses">
          <dl className="grid gap-3">
            <div><dt className="text-sm text-muted">Fee wallet (dev wallet)</dt><dd><Addr v={feeWallet(env)} missing="Not set yet" /></dd></div>
            <div><dt className="text-sm text-muted">$HIVE mint</dt><dd><Addr v={env.NEXT_PUBLIC_HIVE_MINT} missing="Not launched yet" /></dd></div>
          </dl>
          <p>Hive does not run its own on-chain program. Creator fees go to the fee wallet through Pump.fun&apos;s own fee sharing ($HIVE: 100%; tokens launched here: {PROTOCOL.treasuryFeeSharePct}%), and the dev buys back and burns from that wallet by hand, signing in his own wallet. No bot holds a key.</p>
          <p>Source: {gh ? <a href={gh} target="_blank" rel="noreferrer">the Hive repository</a> : "the repository link is not published yet"}, under <code>apps/web/lib/burn.ts</code> (the burn transactions) and <code>services/ranking</code> (the top 3). <code>programs/hive-vault</code> is an on-chain version that is not deployed.</p>
        </Block>

        <Block id="permissions" title="Permissions">
          <ul>
            <li><strong>Trust-based.</strong> The fee wallet is a normal wallet. Whoever holds its key could move what it holds; no program prevents it. It is the dev&apos;s own wallet, so it also holds his own funds.</li>
            <li><strong>The burn page</strong> builds only Pump creator-fee distributions, Pump/PumpSwap buys with a minimum out, and burns of what was bought. The dev approves them in his wallet; the suggested amount is 100% of $HIVE&apos;s creator fees plus {PROTOCOL.treasuryFeeSharePct}% of every other coin&apos;s, and he can change it.</li>
            <li><strong>Fee splits are permanent.</strong> Pump.fun&apos;s fee-sharing admin is revoked when the splits are set, so nobody can redirect them later.</li>
            <li><strong>Everything is on-chain.</strong> Every fee claim, buy and burn is an ordinary transaction from the fee wallet.</li>
          </ul>
        </Block>

        <Block id="allocation" title="Allocation"><SplitBar /></Block>

        <Block id="eligibility" title="Eligibility">
          <p>Checked by the burn page before each burn, from the token&apos;s Pump bonding-curve account and the index:</p>
          <ul>
            <li>Its quote mint is $HIVE.</li>
            <li>Its depth is 1, meaning it is paired directly to $HIVE.</li>
            <li>It is not a mayhem-mode coin and is not on the governance blocklist.</li>
          </ul>
          <p>Checked by the ranking engine, from indexed trades:</p>
          <ul>
            <li>{REASON_TEXT.too_new}: the token must be at least {c.minAgeSlots.toLocaleString("en-US")} slots old (about an hour).</li>
            <li>{REASON_TEXT.too_few_real_buyers}: at least {c.minRealBuyers} real buyers in the window.</li>
          </ul>
          <p className="text-muted">These two thresholds are Hive&apos;s starting values and are still pending final approval before mainnet. They live in config, not code.</p>
        </Block>

        <Block id="ranking" title="Ranking">
          <p>Strategy <code>{STRATEGY_ID}</code>. For each token, over the ranking window:</p>
          <ul>
            <li>A <strong>real buyer</strong> is a wallet other than the creator whose buys minus sells come to at least {compact(c.minBuyerNetQuote, TOKEN_DECIMALS)} $HIVE. Buying and selling back counts for nothing.</li>
            <li><strong>Volume</strong> is the sum of each real buyer&apos;s net buys, capped at {compact(c.perBuyerCapQuote, TOKEN_DECIMALS)} $HIVE per wallet.</li>
            <li><strong>Score</strong> = real buyers × the integer square root of volume. Ties go to the older token, then to the lower mint address.</li>
          </ul>
          <p>The top {PROTOCOL.targets} eligible tokens with a score above zero are selected. All math is integer, so the result is the same on any machine.</p>
          <p className="text-muted">Pearpad, the project that inspired this mechanism, does not publish its formula. This one is Hive&apos;s own.</p>
        </Block>

        <Block id="cycles" title="Cycles">
          <ul>
            <li>A burn happens when the dev runs one. He picks the amount; a SOL reserve is always left in the wallet.</li>
            <li>The page shows the ranking (and its snapshot hash) before he signs. Only the selected tokens are bought.</li>
            <li>Each buy is burned in the same transaction (its guaranteed minimum); the page then offers to burn the slippage margin too.</li>
          </ul>
        </Block>

        <Block id="verify" title="Verify a cycle">
          <ol className="[&>li]:list-decimal">
            <li>Open a finished cycle on the <Link href="/flywheel">Flywheel</Link> page and download its snapshot JSON.</li>
            <li>Compute its SHA-256. It must equal the snapshot hash the burn page showed.</li>
            <li>Run <code>rank(snapshot, config)</code> from <code>services/ranking</code>. The targets it returns must equal the tokens that were bought and burned.</li>
            <li>Follow the cycle&apos;s buy and burn transactions on Solscan. Every token bought must appear in a burn.</li>
          </ol>
          <p className="text-muted">No cycle has finished yet, so there is nothing to download.</p>
        </Block>

        <Block id="audit" title="Audit status">
          <p><strong>Not audited.</strong> The burn transactions and ranking engine have automated tests and were run against Pump.fun on devnet. There is no on-chain program enforcing the rules; burns depend on the dev doing them.</p>
        </Block>

        <Block id="limits" title="Known limits">
          <ul>
            <li>Fees sit in the dev wallet until he burns. How much is burned and when is his decision; the transactions show what he did.</li>
            <li>Ranking relies on an off-chain index of trades. The published snapshot makes the result checkable after the fact, not trustless in advance.</li>
            <li>The {PROTOCOL.treasuryFeeSharePct}% share is set with Pump.fun&apos;s fee sharing at launch and its admin is revoked, so it cannot be changed afterwards.</li>
            <li>Tokens paired to $HIVE cannot themselves be used as a pair for other tokens. Pump limits pairing to one level.</li>
          </ul>
        </Block>
      </div>
    </>
  );
}
