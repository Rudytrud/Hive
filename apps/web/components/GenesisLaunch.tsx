"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useRef, useState } from "react";
import type { GenesisConfig } from "@/lib/genesis-config";
import { GENESIS_HASHES, type GenesisReportRow, type GenesisState } from "@/lib/genesis";
import { WalletButton } from "./WalletButton";

const q = (network: string) => (network === "mainnet-beta" ? "" : `?cluster=${network}`);

export function GenesisLaunch({ config, network, existingHiveMint, vault, vaultProblem, appUrl }: { config: GenesisConfig; network: string; existingHiveMint: string | null; vault: string | null; vaultProblem: string | null; appUrl: string | null }) {
  const { connection } = useConnection();
  const { publicKey, signAllTransactions } = useWallet();
  const [log, setLog] = useState<string[]>([]);
  const [rows, setRows] = useState<GenesisReportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mainnet = network === "mainnet-beta";
  const placeholders = [...(config.hive?.placeholder && !existingHiveMint ? [`$${config.hive.symbol}`] : []), ...config.pairedTokens.filter((t) => t.placeholderMetadata).map((t) => `$${t.symbol}`)];
  const storageKey = publicKey ? `hive-genesis:${network}:${publicKey.toBase58()}` : null;
  const expectedGenesisHash = network === "mainnet-beta" || network === "devnet" ? GENESIS_HASHES[network] : null;
  const blockers = [
    ...(!expectedGenesisHash ? [`Network "${network}" is not supported here (devnet or mainnet-beta only).`] : []),
    ...(vaultProblem ? [vaultProblem] : []),
    ...(!publicKey || signAllTransactions ? [] : ["This wallet cannot sign multiple transactions. Use Phantom, Solflare or Backpack."]),
    ...(mainnet && placeholders.length ? [`Placeholder metadata (${placeholders.join(", ")}) must be replaced before a mainnet launch.`] : []),
    ...(!vault ? ["NEXT_PUBLIC_TREASURY_PDA (the vault) is not set."] : []),
    ...(!existingHiveMint && !config.hive ? ["No $HIVE mint is set and the config has no `hive` entry."] : []),
    ...(config.pairedTokens.length === 0 ? ["The config lists no paired tokens."] : []),
  ];

  async function start() {
    if (running.current || !publicKey || !signAllTransactions || !vault || !storageKey || !expectedGenesisHash) return;
    running.current = true;
    setBusy(true);
    setError(null);
    setLog([]);
    try {
      const { runGenesis } = await import("@/lib/genesis");
      const result = await runGenesis({
        connection,
        expectedGenesisHash,
        signer: { publicKey, signAll: (txs) => signAllTransactions(txs) },
        config,
        vault: new PublicKey(vault),
        existingHiveMint: existingHiveMint ? new PublicKey(existingHiveMint) : undefined,
        appUrl: appUrl ?? window.location.origin,
        store: {
          load: () => {
            const s = localStorage.getItem(storageKey);
            return s ? (JSON.parse(s) as GenesisState) : null;
          },
          save: (s) => localStorage.setItem(storageKey, JSON.stringify(s)),
        },
        register: async (c) => {
          const res = await fetch("/api/launch/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c) }).catch(() => null);
          return !!res?.ok; // 403 while in prelaunch: the indexer picks the coin up once $HIVE is configured
        },
        log: (l) => setLog((x) => [...x, l]),
      });
      setRows(result);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/reject|denied|cancel/i.test(msg) ? "You declined in your wallet. Press the button again to continue where it stopped." : msg);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  /** Downloads the journal without the raw mint keys (they only matter for a coin whose create has not landed). */
  function downloadState() {
    if (!storageKey) return;
    const raw = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as GenesisState;
    for (const c of Object.values(raw.coins ?? {})) delete c.mintSecret;
    const blob = new Blob([JSON.stringify(raw, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `hive-genesis-${network}.json`;
    a.click();
  }

  return (
    <div className="card max-w-[760px] px-7 py-6">
      <p className={`text-sm font-semibold ${mainnet ? "text-danger" : "text-muted"}`}>Network: {network}{mainnet ? " (real SOL)" : ""}</p>
      <h2 className="mt-3 text-base font-semibold">What this launches</h2>
      <ol className="mt-2 list-decimal pl-5 text-[0.9375rem] leading-relaxed">
        {existingHiveMint ? (
          <li>$HIVE already exists: {existingHiveMint}. Only the paired coins are launched.</li>
        ) : (
          <li>
            ${config.hive!.symbol} ({config.hive!.name}), quoted in SOL, dev buy {config.hive!.devBuySol} SOL, creator fees 100% to the vault.
          </li>
        )}
        {config.pairedTokens.map((t) => (
          <li key={t.symbol}>
            ${t.symbol} ({t.name}), quoted in $HIVE, dev buy {t.devBuyHive} $HIVE, {t.treasuryShareBps / 100}% of creator fees to the vault.
          </li>
        ))}
      </ol>
      <p className="mt-3 text-sm text-muted">
        One wallet approval per step (create, dev buy, fee sharing for each coin). If anything stops, press the button again: finished steps are skipped and the same mint addresses are reused. Progress is kept in this browser (same site and wallet only, one tab at a time; do not clear site data mid-launch). The download is a record of signatures, not a restore file.
      </p>
      {placeholders.length > 0 && <p className="mt-3 text-sm text-danger">Placeholder images/metadata: {placeholders.join(", ")}. Replace them in config/genesis-paired-tokens.json before mainnet.</p>}
      {blockers.map((b) => (
        <p key={b} className="mt-2 text-sm text-danger">{b}</p>
      ))}
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I reviewed the names, tickers, metadata and dev-buy amounts above.
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <WalletButton />
        <button className="btn btn-primary" disabled={!publicKey || !reviewed || busy || blockers.length > 0} aria-disabled={!publicKey || !reviewed || busy || blockers.length > 0} onClick={start}>
          {busy ? "Launching…" : existingHiveMint ? `Launch ${config.pairedTokens.length} paired coins` : `Launch $${config.hive?.symbol} + ${config.pairedTokens.length} paired coins`}
        </button>
        {publicKey && (
          <button className="btn btn-ghost text-sm" onClick={downloadState}>
            Download record
          </button>
        )}
      </div>
      {log.length > 0 && <pre className="mt-5 overflow-x-auto whitespace-pre-wrap text-xs leading-relaxed text-muted">{log.join("\n")}</pre>}
      {error && <p className="mt-4 text-sm text-danger" role="alert">{error}</p>}
      {rows && (
        <ul className="mt-5 space-y-2 text-sm">
          {rows.map((r) => (
            <li key={r.mint}>
              <strong>${r.symbol}</strong> {r.status}:{" "}
              <a className="underline" href={`https://explorer.solana.com/address/${r.mint}${q(network)}`} target="_blank" rel="noreferrer">
                {r.mint}
              </a>
              {r.role === "paired" && <span className="text-muted"> (site index: {r.registered === true ? "registered" : "indexer will pick it up"})</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
