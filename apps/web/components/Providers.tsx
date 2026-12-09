"use client";

import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { useMemo, type ReactNode } from "react";
import { MotionConfig } from "motion/react";
import { env } from "@/lib/env";

function browserRpc(): string {
  if (env.NEXT_PUBLIC_SOLANA_RPC_URL) return env.NEXT_PUBLIC_SOLANA_RPC_URL;
  if (env.NEXT_PUBLIC_SOLANA_NETWORK === "localnet") return "http://127.0.0.1:8899";
  // Same-origin proxy. The paid RPC URL stays on the server. Absolute, because web3.js rejects a relative URL.
  if (typeof window === "undefined") return "http://127.0.0.1:1/api/rpc";
  return `${window.location.origin}/api/rpc`;
}

export function Providers({ children }: { children: ReactNode }) {
  const endpoint = useMemo(() => browserRpc(), []);
  // An empty adapter list means "Wallet Standard only": every compliant wallet registers itself.
  const wallets = useMemo(() => [], []);
  return (
    <MotionConfig reducedMotion="user">
      <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed", wsEndpoint: "ws://127.0.0.1:1/" }}>
        <WalletProvider wallets={wallets} autoConnect>
          {children}
        </WalletProvider>
      </ConnectionProvider>
    </MotionConfig>
  );
}
