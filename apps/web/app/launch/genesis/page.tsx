import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicKey } from "@solana/web3.js";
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
  // The fee destination must be the vault PDA of the program we deployed, not just any valid address.
  let vaultProblem: string | null = null;
  try {
    const derived = PublicKey.findProgramAddressSync([Buffer.from("sol_vault")], new PublicKey(env.NEXT_PUBLIC_HIVE_PROGRAM_ID!))[0].toBase58();
    if (derived !== env.NEXT_PUBLIC_TREASURY_PDA) vaultProblem = `NEXT_PUBLIC_TREASURY_PDA (${env.NEXT_PUBLIC_TREASURY_PDA ?? "unset"}) is not the vault PDA of program ${env.NEXT_PUBLIC_HIVE_PROGRAM_ID} (${derived}).`;
  } catch {
    vaultProblem = "NEXT_PUBLIC_HIVE_PROGRAM_ID is not set or invalid, so the vault address cannot be verified.";
  }
  return (
    <>
      <PageHeader title="Genesis launch" lede="Launch the paired coins in the existing $HIVE, from your own wallet." />
      <div className="shell pb-16">
        <GenesisLaunch
          config={config}
          network={env.NEXT_PUBLIC_SOLANA_NETWORK}
          hiveMintFixed={env.NEXT_PUBLIC_HIVE_MINT ?? config.hive.mint ?? null}
          vault={env.NEXT_PUBLIC_TREASURY_PDA ?? null}
          vaultProblem={vaultProblem}
          appUrl={env.NEXT_PUBLIC_APP_URL ?? null}
        />
      </div>
    </>
  );
}
