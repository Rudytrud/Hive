import type { Metadata } from "next";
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
      <div className="min-w-0 max-w-[70ch] space-y-4 [overflow-wrap:anywhere] text-[0.9375rem] leading-relaxed text-[#cfccc4] [&_a]:underline [&_code]:font-mono [&_code]:text-[0.8125rem] [&_code]:text-honey [&_li]:ml-5 [&_li]:list-disc [&_li]:pl-1">{children}</div>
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
            <a key={id} href={`#${id}`} className="underline hover:text-ivory">{label}</a>
          ))}
        </nav>

        <Block id="addresses" title="Addresses">
          <dl className="grid gap-3">
            <div><dt className="text-sm text-muted">hive-vault program</dt><dd><Addr v={env.NEXT_PUBLIC_HIVE_PROGRAM_ID} missing="Not deployed yet" /></dd></div>
            <div><dt className="text-sm text-muted">Treasury vault, PDA seed <code>sol_vault</code></dt><dd><Addr v={env.NEXT_PUBLIC_TREASURY_PDA} missing="Not deployed yet" /></dd></div>
            <div><dt className="text-sm text-muted">$HIVE mint</dt><dd><Addr v={env.NEXT_PUBLIC_HIVE_MINT} missing="Not launched yet" /></dd></div>
          </dl>
          <p>Other accounts are derived from the program ID: config (seed <code>config</code>), a pending config change (seed <code>pending_config</code>, exists only during a timelock) and one account per cycle (seed <code>cycle</code> plus the cycle number).</p>
          <p>Source: {gh ? <a href={gh} target="_blank" rel="noreferrer">the Hive repository</a> : "the repository link is not published yet"}, under <code>programs/hive-vault</code> and <code>services/ranking</code>.</p>
        </Block>

        <Block id="permissions" title="Permissions">
          <ul>
            <li><strong>Nobody</strong> can withdraw. The program has no instruction that sends vault SOL or tokens to a wallet.</li>
            <li><strong>Keeper</strong> can open a cycle by committing targets, buy $HIVE and the committed targets through the Pump and PumpSwap programs only, and burn. Each buy is checked on-chain: the instruction must be an allowed buy, spend must stay inside the cycle budget, and the vault&apos;s token balance must rise by at least the stated minimum.</li>
            <li><strong>Guardian</strong> can pause. <strong>Admin</strong> can pause, unpause, and propose config changes.</li>
            <li><strong>Config changes</strong> wait at least {PROTOCOL.timelockHours} hours between <code>propose_config</code> and <code>apply_config</code>, and cannot apply while a cycle is open.</li>
            <li><strong>Burns and finalizing are permissionless.</strong> If the keeper stops, anyone can burn what the vault bought and close the cycle.</li>
            <li><strong>Upgrade authority</strong> is the largest remaining trust: whoever holds it can replace the program. It will be listed here at deployment and is meant to be a multisig.</li>
          </ul>
        </Block>

        <Block id="allocation" title="Allocation"><SplitBar /></Block>

        <Block id="eligibility" title="Eligibility">
          <p>Checked on-chain when targets are committed, by reading the token&apos;s Pump bonding-curve account:</p>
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
            <li>A cycle can open when the vault holds the configured minimum, the minimum interval has passed, the protocol is not paused, and no cycle is open.</li>
            <li>Opening a cycle writes the snapshot hash, the selected mints and the budgets to the cycle account. Buys for any other mint are rejected.</li>
            <li>A cycle closes only when everything it bought has been burned.</li>
          </ul>
        </Block>

        <Block id="verify" title="Verify a cycle">
          <ol className="[&>li]:list-decimal">
            <li>Open a finished cycle on the <Link href="/flywheel">Flywheel</Link> page and download its snapshot JSON.</li>
            <li>Compute its SHA-256. It must equal <code>snapshot_hash</code> in the on-chain cycle account.</li>
            <li>Run <code>rank(snapshot, config)</code> from <code>services/ranking</code>. The targets it returns must equal the mints stored in the cycle account.</li>
            <li>Follow the cycle&apos;s buy and burn transactions on Solscan. Every token bought must appear in a burn.</li>
          </ol>
          <p className="text-muted">No cycle has finished yet, so there is nothing to download.</p>
        </Block>

        <Block id="audit" title="Audit status">
          <p><strong>Not audited.</strong> The vault program has unit tests for its allocation math and parameter checks, and the keeper and ranking engine have automated tests. The program&apos;s on-chain instructions have not been run against the live Pump programs. An independent review is required before the vault holds meaningful funds.</p>
        </Block>

        <Block id="limits" title="Known limits">
          <ul>
            <li>Slippage limits on buys are supplied by the keeper. A compromised keeper could accept poor prices, bounded by the per-cycle spend cap. It could not take funds.</li>
            <li>Ranking relies on an off-chain index of trades. The committed snapshot makes the result checkable after the fact, not trustless in advance.</li>
            <li>A token&apos;s creator can change its own fee split after launch, so the {PROTOCOL.treasuryFeeSharePct}% share from tokens launched here is not guaranteed forever.</li>
            <li>Tokens paired to $HIVE cannot themselves be used as a pair for other tokens. Pump limits pairing to one level.</li>
          </ul>
        </Block>
      </div>
    </>
  );
}
