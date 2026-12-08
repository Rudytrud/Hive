"use client";

import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { clusterApiUrl } from "@solana/web3.js";
import { useMemo, type ReactNode } from "react";
import { MotionConfig } from "motion/react";
import { env } from "@/lib/env";

export function Providers({ children }: { children: ReactNode }) {
  const endpoint = useMemo(() => {
    if (env.NEXT_PUBLIC_SOLANA_RPC_URL) return env.NEXT_PUBLIC_SOLANA_RPC_URL;
    return env.NEXT_PUBLIC_SOLANA_NETWORK === "localnet" ? "http://127.0.0.1:8899" : clusterApiUrl(env.NEXT_PUBLIC_SOLANA_NETWORK);
  }, []);
  // An empty adapter list means "Wallet Standard only": every compliant wallet registers itself.
  const wallets = useMemo(() => [], []);
  return (
    <MotionConfig reducedMotion="user">
      <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
        <WalletProvider wallets={wallets} autoConnect>
          {children}
        </WalletProvider>
      </ConnectionProvider>
    </MotionConfig>
  );
}
