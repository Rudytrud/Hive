import type { Metadata } from "next";
import { FeaturedCoins } from "@/components/FeaturedCoins";
import { PageHeader } from "@/components/ui";
import { launchedCoins } from "@/lib/featured";

export const metadata: Metadata = { title: "Bee and Honey", robots: { index: false, follow: false } };

/**
 * Bee and Honey are launched by Pip on Proxima, paired with $HIVE. This page no longer runs a launch.
 */
export default function GenesisPage() {
  const coins = launchedCoins();
  return (
    <>
      <PageHeader
        title="Bee and Honey"
        lede="Bee and Honey were launched directly on Pump.fun, paired with $HIVE. This page does not launch them."
      />
      <div className="shell pb-16">
        <FeaturedCoins coins={coins} />
      </div>
    </>
  );
}
