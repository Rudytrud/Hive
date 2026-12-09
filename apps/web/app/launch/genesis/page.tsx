import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GenesisLaunch } from "@/components/GenesisLaunch";
import { PageHeader } from "@/components/ui";
import { env } from "@/lib/env";
import { parseGenesisConfig } from "@/lib/genesis-config";
import raw from "../../../../../config/genesis-paired-tokens.json";

export const metadata: Metadata = { title: "Genesis launch", robots: { index: false, follow: false } };

/**
 * Admin page for launch day: $HIVE and its genesis paired coins (config/genesis-paired-tokens.json), signed in the
 * operator's own wallet. Hidden unless NEXT_PUBLIC_GENESIS_UI=true. Anyone who enables it can only spend their
 * own wallet's SOL; nothing here holds keys or has privileges.
 */
export default function GenesisPage() {
  if (process.env.NEXT_PUBLIC_GENESIS_UI !== "true") notFound();
  const config = parseGenesisConfig(raw);
  return (
    <>
      <PageHeader title="Genesis launch" lede="Launch $HIVE and its paired coins in one sitting, from your own wallet." />
      <div className="shell pb-16">
        <GenesisLaunch
          config={config}
          network={env.NEXT_PUBLIC_SOLANA_NETWORK}
          existingHiveMint={env.NEXT_PUBLIC_HIVE_MINT ?? null}
          vault={env.NEXT_PUBLIC_TREASURY_PDA ?? null}
          appUrl={env.NEXT_PUBLIC_APP_URL ?? null}
        />
      </div>
    </>
  );
}
