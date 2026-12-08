"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useRef, useState } from "react";
import { shortAddress } from "@hive/shared";

/**
 * Wallets are discovered through Wallet Standard (Phantom, Solflare, Backpack and
 * any other compliant wallet register themselves). Hive never sees a private key.
 */
export function WalletButton({ fullWidth = false }: { fullWidth?: boolean }) {
  const { wallets, wallet, publicKey, connecting, connected, select, connect, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  // select() only stores the choice; connect once the adapter is actually selected.
  useEffect(() => {
    if (!pending.current || !wallet || connected || connecting) return;
    pending.current = false;
    connect().catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : "";
      setError(/reject/i.test(msg) ? "Connection request was declined in the wallet." : "Could not connect to that wallet. Unlock it and try again.");
    });
  }, [wallet, connected, connecting, connect]);

  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);
  const width = fullWidth ? "w-full" : "";

  if (connected && publicKey) {
    const address = publicKey.toBase58();
    return (
      <div ref={ref} className={`relative ${width}`}>
        <button type="button" className={`btn btn-quiet num font-mono text-sm ${width}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span aria-hidden="true" className="h-2 w-2 bg-honey" style={{ clipPath: "var(--hex-clip)" }} />
          {shortAddress(address)}
        </button>
        {open && (
          <div role="menu" className="absolute right-0 z-50 mt-2 w-56 rounded-2xl border border-line bg-surface p-1.5 shadow-[0_18px_40px_-16px_rgba(60,40,10,0.35)]">
            <button
              role="menuitem"
              type="button"
              className="flex min-h-11 w-full items-center px-3 text-left text-sm rounded-xl hover:bg-raised"
              onClick={async () => {
                await navigator.clipboard.writeText(address);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Address copied" : "Copy address"}
            </button>
            <button
              role="menuitem"
              type="button"
              className="flex min-h-11 w-full items-center px-3 text-left text-sm rounded-xl hover:bg-raised"
              onClick={() => {
                setOpen(false);
                void disconnect();
              }}
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={ref} className={`relative ${width}`}>
      <button
        type="button"
        className={`btn btn-primary ${width}`}
        aria-expanded={open}
        disabled={connecting}
        onClick={() => {
          setError(null);
          setOpen((v) => !v);
        }}
      >
        {connecting ? "Connecting…" : "Connect Wallet"}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-2 w-72 max-w-[calc(100vw-2.5rem)] rounded-2xl border border-line bg-surface p-1.5 shadow-[0_18px_40px_-16px_rgba(60,40,10,0.35)]">
          {installed.length === 0 ? (
            <p className="px-3 py-3 text-sm leading-relaxed text-muted">
              No Solana wallet found in this browser. Install{" "}
              <a className="text-ink underline" href="https://phantom.com/download" target="_blank" rel="noreferrer">
                Phantom
              </a>{" "}
              or{" "}
              <a className="text-ink underline" href="https://solflare.com/download" target="_blank" rel="noreferrer">
                Solflare
              </a>
              , then reload this page.
            </p>
          ) : (
            installed.map((w) => (
              <button
                key={w.adapter.name}
                role="menuitem"
                type="button"
                className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm rounded-xl hover:bg-raised"
                onClick={() => {
                  setOpen(false);
                  pending.current = true;
                  select(w.adapter.name);
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={w.adapter.icon} alt="" width={20} height={20} />
                {w.adapter.name}
              </button>
            ))
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-2.5rem)] rounded-xl border border-danger/50 bg-surface px-3 py-2 text-sm text-ink">
          {error}
        </p>
      )}
    </div>
  );
}
