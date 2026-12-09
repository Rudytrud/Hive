import type { Metadata } from "next";
import { feeWallet } from "@hive/config";
import { BurnPanel } from "@/components/BurnPanel";
import { PageHeader } from "@/components/ui";
import { env } from "@/lib/env";
import { genesisFeeCoins } from "@/lib/featured";
import { parseGenesisConfig } from "@/lib/genesis-config";
import raw from "../../../../../config/genesis-paired-tokens.json";

export const metadata: Metadata = { title: "Buyback and burn", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Owner-only buyback and burn, signed in the fee wallet (Pip's 73ko...). Not linked from the navigation. Anyone can open
 * the page, but it only builds transactions for the connected wallet and refuses any wallet other than the fee wallet;
 * it holds no key and has no privileges.
 */
export default function BurnPage() {
  const config = parseGenesisConfig(raw);
  const treasuryShareBps = config.pairedTokens[0]?.treasuryShareBps ?? 2000;
  return (
    <>
      <PageHeader title="Buyback and burn" lede="Claim the creator fees, then buy and burn $HIVE and the top 3, from your own wallet." />
      <div className="shell pb-16">
        <BurnPanel network={env.NEXT_PUBLIC_SOLANA_NETWORK} hiveMint={env.NEXT_PUBLIC_HIVE_MINT ?? null} feeWallet={feeWallet(env) ?? null} treasuryShareBps={treasuryShareBps} genesisCoins={genesisFeeCoins(config)} />
      </div>
    </>
  );
}
