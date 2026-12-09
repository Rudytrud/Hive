import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
import { feeWallet } from "@hive/config";
import { GenesisLaunch } from "@/components/GenesisLaunch";
import { PageHeader } from "@/components/ui";
import { env } from "@/lib/env";
import { parseGenesisConfig } from "@/lib/genesis-config";
import raw from "../../../../../config/genesis-paired-tokens.json";

export const metadata: Metadata = { title: "Genesis launch", robots: { index: false, follow: false } };

/**
 * Admin page for launch day: the genesis paired coins (config/genesis-paired-tokens.json) quoted in the existing $HIVE, signed in the
 * operator's own wallet. Hidden unless NEXT_PUBLIC_GENESIS_UI=true. Anyone who enables it can only spend their
 * own wallet's SOL; nothing here holds keys or has privileges.
 */
export default function GenesisPage() {
  if (process.env.NEXT_PUBLIC_GENESIS_UI !== "true") notFound();
  const config = parseGenesisConfig(raw);
  // The fee destination: NEXT_PUBLIC_HIVE_FEE_WALLET, else the mainnet dev wallet 73ko... (normally the launch wallet).
  const wallet = feeWallet(env) ?? null;
  let feeWalletProblem: string | null = null;
  if (!wallet) feeWalletProblem = "NEXT_PUBLIC_HIVE_FEE_WALLET is not set, so there is nowhere to send the fees.";
  else if (!PublicKey.isOnCurve(new PublicKey(wallet).toBytes())) feeWalletProblem = `The fee wallet ${wallet} is a program address (PDA), not a wallet: its fees could never be spent.`;
  return (
    <>
      <PageHeader title="Genesis launch" lede="Launch the paired coins in the existing $HIVE, from your own wallet." />
      <div className="shell pb-16">
        <GenesisLaunch
          config={config}
          network={env.NEXT_PUBLIC_SOLANA_NETWORK}
          hiveMintFixed={env.NEXT_PUBLIC_HIVE_MINT ?? config.hive.mint ?? null}
          feeWallet={wallet}
          feeWalletProblem={feeWalletProblem}
          appUrl={env.NEXT_PUBLIC_APP_URL ?? null}
        />
      </div>
    </>
  );
}
