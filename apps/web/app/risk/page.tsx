import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
export const metadata: Metadata = { title: "Risk disclosures" };
export default function Page() {
  return (
    <>
      <PageHeader title="Risk disclosures" lede="Read this before you launch or buy anything." />
      <div className="shell max-w-[46rem] space-y-5 pb-10 text-[0.9375rem] leading-relaxed text-[#cfccc4] [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-ivory [&_a]:underline">
        <h2>You can lose everything</h2>
        <p>Tokens launched on bonding curves are highly volatile and most lose nearly all of their value. Only use money you can afford to lose.</p>
        <h2>The program is not audited</h2>
        <p>The Hive vault program has not had an independent security review. A bug could freeze or destroy treasury funds. The program can be upgraded by whoever holds its upgrade authority.</p>
        <h2>Paired tokens depend on $HIVE</h2>
        <p>Tokens here are priced in $HIVE. If $HIVE falls, every paired token falls in dollar terms even if its $HIVE price is unchanged. You also need $HIVE to buy them and receive $HIVE when you sell.</p>
        <h2>Buybacks are not guaranteed</h2>
        <p>Buybacks depend on trading fees, on the keeper running, and on a token ranking in the top three. Rules can change through a timelocked config update. The protocol can be paused.</p>
        <h2>Third-party dependencies</h2>
        <p>Hive relies on Pump.fun and PumpSwap programs, which can change their fees or behaviour at any time and are outside Hive&apos;s control.</p>
      </div>
    </>
  );
}
