import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
export const metadata: Metadata = { title: "Documentation" };
export default function Page() {
  return (
    <>
      <PageHeader title="Documentation" lede="How Hive works, in the order you will meet it." />
      <div className="shell max-w-[46rem] space-y-5 pb-10 text-[0.9375rem] leading-relaxed text-[#3a362f] [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-ink [&_a]:underline">
        <h2>What Hive is</h2>
        <p>Hive is a set of tokens that all trade against one token, $HIVE. Trading produces creator fees. A program collects those fees and uses them to buy $HIVE and the three strongest paired tokens, then burns everything it bought.</p>
        <h2>Launching a token</h2>
        <p>The Launch page creates a Pump.fun coin whose bonding curve is quoted in $HIVE instead of SOL. You sign the transactions in your own wallet. Buyers of your token pay in $HIVE, so they need to hold $HIVE first. A share of your token&apos;s creator fees goes to the Hive treasury; you keep the rest.</p>
        <h2>How a token earns buybacks</h2>
        <p>Before each cycle, paired tokens are ranked by how many real buyers they had and how much those buyers bought net of sells. The top three share half of the cycle&apos;s budget equally; if fewer qualify, those that do split that half between them. The exact rules are on the <a href="/proof#ranking">Proof</a> page.</p>
        <h2>What a cycle does</h2>
        <p>Collect fees, rank, commit the selection on-chain, buy, burn, close. The <a href="/flywheel">Flywheel</a> page shows the current step and the <a href="/activity">Activity</a> page lists every transaction.</p>
        <h2>For developers</h2>
        <p>The repository contains the ranking engine, indexer, the burn page (buyback and burn from the dev wallet), this site, and an on-chain vault program that is not deployed. Setup and deployment steps are in its README.</p>
      </div>
    </>
  );
}
