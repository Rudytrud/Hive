import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
export const metadata: Metadata = { title: "Risk disclosures" };
export default function Page() {
  return (
    <>
      <PageHeader title="Risk disclosures" lede="Read this before you launch or buy anything." />
      <div className="shell max-w-[46rem] space-y-5 pb-10 text-[0.9375rem] leading-relaxed text-[#3a362f] [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-ink [&_a]:underline">
        <h2>You can lose everything</h2>
        <p>Tokens launched on bonding curves are highly volatile and most lose nearly all of their value. Only use money you can afford to lose.</p>
        <h2>Burns are done by hand from the dev wallet</h2>
        <p>Creator fees go to the Hive dev wallet, not to a program. The dev buys back and burns from it himself; nothing on-chain forces him to, and the wallet also holds his own funds. Nothing has had an independent security review.</p>
        <h2>Paired tokens depend on $HIVE</h2>
        <p>Tokens here are priced in $HIVE. If $HIVE falls, every paired token falls in dollar terms even if its $HIVE price is unchanged. You also need $HIVE to buy them and receive $HIVE when you sell.</p>
        <h2>Buybacks are not guaranteed</h2>
        <p>Buybacks depend on trading fees, on the dev running them, and on a token ranking in the top three.</p>
        <h2>Third-party dependencies</h2>
        <p>Hive relies on Pump.fun and PumpSwap programs, which can change their fees or behaviour at any time and are outside Hive&apos;s control.</p>
      </div>
    </>
  );
}
