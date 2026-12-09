"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useRef, useState } from "react";
import type { GenesisConfig } from "@/lib/genesis-config";
import { fmtSol, GENESIS_HASHES, type GenesisPreflight, type GenesisReportRow, type GenesisState } from "@/lib/genesis";
import { WalletButton } from "./WalletButton";

const q = (network: string) => (network === "mainnet-beta" ? "" : `?cluster=${network}`);
const isAddress = (v: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);

/** Launches the paired coins (BEE, HONEY, ...) quoted in $HIVE. $HIVE itself is launched outside Hive (Proxima on Pump.fun). */
export function GenesisLaunch({ config, network, hiveMintFixed, feeWallet, feeWalletProblem, appUrl }: { config: GenesisConfig; network: string; hiveMintFixed: string | null; feeWallet: string | null; feeWalletProblem: string | null; appUrl: string | null }) {
  const { connection } = useConnection();
  const { publicKey, signAllTransactions } = useWallet();
  const [hiveInput, setHiveInput] = useState(hiveMintFixed ?? "");
  const [log, setLog] = useState<string[]>([]);
  const [rows, setRows] = useState<GenesisReportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pre, setPre] = useState<GenesisPreflight | null>(null);
  const [checkedFor, setCheckedFor] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mainnet = network === "mainnet-beta";
  const net = network === "mainnet-beta" || network === "devnet" ? network : null;
  const expectedGenesisHash = net ? GENESIS_HASHES[net] : null;
  const hiveMint = hiveInput.trim();
  const placeholders = config.pairedTokens.filter((t) => t.placeholderMetadata).map((t) => `$${t.symbol}`);
  const storageKey = publicKey ? `hive-genesis:${network}:${publicKey.toBase58()}` : null;
  const wantLauncher = net ? config.launchWallet[net] : undefined;
  const blockers = [
    ...(!expectedGenesisHash ? [`Network "${network}" is not supported here (devnet or mainnet-beta only).`] : []),
    ...(feeWalletProblem ? [feeWalletProblem] : []),
    ...(publicKey && !signAllTransactions ? ["This wallet cannot sign multiple transactions. Use Phantom, Solflare or Backpack."] : []),
    ...(publicKey && wantLauncher && wantLauncher !== publicKey.toBase58() ? [`Connect the launch wallet ${wantLauncher} (connected: ${publicKey.toBase58()}).`] : []),
    ...(hiveMint && !isAddress(hiveMint) ? ["The $HIVE mint is not a valid address."] : []),
    ...(config.pairedTokens.length === 0 ? ["The config lists no paired tokens."] : []),
  ];
  const ready = pre?.ok && checkedFor === `${hiveMint}:${publicKey?.toBase58()}` && blockers.length === 0;

  async function check() {
    if (!publicKey || !feeWallet || !expectedGenesisHash || !isAddress(hiveMint)) return;
    setError(null);
    setPre(null);
    try {
      const { genesisPreflight } = await import("@/lib/genesis");
      const r = await genesisPreflight({ connection, expectedGenesisHash, config, feeWallet: new PublicKey(feeWallet), hiveMint: new PublicKey(hiveMint), creator: publicKey, state: storageKey ? (JSON.parse(localStorage.getItem(storageKey) ?? "null") as GenesisState | null) : null });
      setPre(r);
      setCheckedFor(`${hiveMint}:${publicKey.toBase58()}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function start() {
    if (running.current || !ready || !publicKey || !signAllTransactions || !feeWallet || !storageKey || !expectedGenesisHash) return;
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
        feeWallet: new PublicKey(feeWallet),
        hiveMint: new PublicKey(hiveMint),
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
          return !!res?.ok; // 403 while in prelaunch: the indexer picks the coin up once the site is live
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

  const feeStep = pre?.hiveFeeShareNeeded;
  const devBuyText = (t: GenesisConfig["pairedTokens"][number]) => (Number(t.devBuySol) > 0 ? `dev buy worth ${t.devBuySol} SOL (SOL -> $HIVE -> $${t.symbol} in one swap)` : Number(t.devBuyHive) > 0 ? `dev buy ${t.devBuyHive} $HIVE` : "no dev buy");
  const approvalNow = log.filter((l) => l.startsWith("approval ")).length;
  const shown = config.pairedTokens.map((t) => `$${t.symbol}`).join(" and ");
  // Fee wallet = launch wallet (the mainnet setup): one 100% shareholder, so each coin's fees are still paid per coin.
  const direct = !!feeWallet && (publicKey ? publicKey.toBase58() === feeWallet : wantLauncher === feeWallet);
  const splitText = (t: GenesisConfig["pairedTokens"][number]) => (direct ? `100% to you (the fee wallet; ${t.treasuryShareBps / 100}% of it is the buyback budget)` : `${(10_000 - t.treasuryShareBps) / 100}% to you, ${t.treasuryShareBps / 100}% to the fee wallet`);

  return (
    <div className="card max-w-[760px] px-7 py-6">
      <p className={`text-sm font-semibold ${mainnet ? "text-danger" : "text-muted"}`}>Network: {network}{mainnet ? " (real SOL)" : ""}</p>
      <p className="mt-1 text-sm">
        Fee wallet (where the fees go): <code className="break-all">{feeWallet ?? "not set"}</code>. Normally this is your launch wallet itself (73ko… on mainnet): then every coin&apos;s fees come to you, and /admin/burn counts 100% of $HIVE&apos;s and {(config.pairedTokens[0]?.treasuryShareBps ?? 2000) / 100}% of each coin&apos;s toward buybacks. Fee splits are permanent once set.
      </p>

      <h2 className="mt-4 text-base font-semibold">What happens</h2>
      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[0.9375rem] leading-relaxed">
        <li>
          <strong>Connect your wallet</strong>{wantLauncher ? <> ({wantLauncher.slice(0, 4)}…{wantLauncher.slice(-4)}, the $HIVE creator and launch wallet)</> : null}.
        </li>
        <li>
          <strong>Check $HIVE.</strong> {hiveMintFixed ? "The $HIVE mint is set below." : "Paste the $HIVE mint from Proxima."} Press <em>Check $HIVE</em>: it confirms $HIVE is a live Pump.fun coin, whether its fees already go to the fee wallet, and that you have enough SOL.
        </li>
        <li>
          <strong>Approval 1 of 2</strong>: your wallet asks once to approve {feeStep === false ? "" : "up to "}{config.pairedTokens.length + (feeStep === false ? 0 : 1)} transactions: {feeStep === false ? "" : "$HIVE fee sharing (100% to the Hive fee wallet, only if not set yet), "}
          {config.pairedTokens.map((t) => `create $${t.symbol}`).join(", ")}. Approve all.
        </li>
        <li>
          <strong>Approval 2 of 2</strong>, about 10–20 seconds later: {config.pairedTokens.map((t) => `$${t.symbol} ${devBuyText(t)}, $${t.symbol} fee sharing (${splitText(t)})`).join("; ")}. Approve all.
        </li>
        <li>
          <strong>Done.</strong> Write down the two mint addresses shown at the end. Keep this tab open until then.
        </li>
      </ol>
      <p className="mt-3 text-sm text-muted">
        If anything stops (a declined prompt, a dropped connection), press the launch button again: finished steps are skipped, the same mint addresses are reused, nothing is bought twice. A rerun may ask for one more approval for what is left. Progress is kept in this browser (same site and wallet, one tab).
      </p>

      <h2 className="mt-5 text-base font-semibold">$HIVE (launched by you on Proxima)</h2>
      {hiveMintFixed ? (
        <p className="mt-1 break-all text-[0.9375rem]">{hiveMintFixed}</p>
      ) : (
        <input className="field mt-1" placeholder="$HIVE mint address" value={hiveInput} onChange={(e) => { setHiveInput(e.target.value); setPre(null); }} aria-label="$HIVE mint address" />
      )}

      <h2 className="mt-5 text-base font-semibold">Coins</h2>
      <ul className="mt-2 space-y-3">
        {config.pairedTokens.map((t) => (
          <li key={t.symbol} className="flex items-center gap-3 text-[0.9375rem] leading-snug">
            {/^https:\/\/hivelaunch\.fun\//.test(t.uri) ? <img src={t.uri.replace(/^https:\/\/hivelaunch\.fun/, "").replace(/\.json$/, ".png")} alt="" width={44} height={44} className="rounded-lg" /> : null}
            <span>
              <strong>{t.name}</strong> (${t.symbol}), quoted in $HIVE: {devBuyText(t)}; creator fees {splitText(t)}.
              <br />
              <span className="break-all text-xs text-muted">{t.uri}</span>
            </span>
          </li>
        ))}
      </ul>
      {placeholders.length > 0 && <p className="mt-3 text-sm text-danger">Placeholder images/metadata: {placeholders.join(", ")}. Replace them in config/genesis-paired-tokens.json before mainnet.</p>}
      {blockers.map((b) => (
        <p key={b} className="mt-2 text-sm text-danger">{b}</p>
      ))}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <WalletButton />
        <button className="btn btn-ghost" disabled={!publicKey || !isAddress(hiveMint) || blockers.length > 0 || busy} aria-disabled={!publicKey || !isAddress(hiveMint) || blockers.length > 0 || busy} onClick={check}>
          Check $HIVE
        </button>
      </div>
      {pre && (
        <div className="mt-4 text-sm leading-relaxed">
          <p className={pre.ok ? "font-semibold" : "font-semibold text-danger"}>{pre.ok ? "Ready: every check passed." : "Not ready:"}</p>
          {pre.hive && <p>$HIVE is a live Pump.fun coin ({pre.hive.stage === "curve" ? "on its bonding curve" : "graduated to PumpSwap"}).</p>}
          {pre.fee && <p>$HIVE fee sharing: {pre.hiveFeeShareNeeded ? "not set yet. Approval 1 sets it: 100% of $HIVE's creator fees to the Hive fee wallet." : pre.fee.detail}</p>}
          <p>SOL needed for the rest of the launch: about {fmtSol(pre.needSol)} SOL (dev buys, rent, fees); this wallet holds {fmtSol(pre.haveSol)} SOL.</p>
          {pre.needHive > 0n && <p>$HIVE needed for $HIVE-paid dev buys: {pre.needHive.toString()} base units; this wallet holds {pre.haveHive.toString()}.</p>}
          {pre.problems.map((p) => (
            <p key={p} className="text-danger">• {p}</p>
          ))}
        </div>
      )}
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I checked the names, tickers, images and dev buys above.
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button className="btn btn-primary" disabled={!ready || !reviewed || busy} aria-disabled={!ready || !reviewed || busy} onClick={start}>
          {busy ? (approvalNow ? `Approval ${approvalNow} of 2: check your wallet…` : "Preparing…") : `Launch ${shown}`}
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
              <span className="text-muted"> (site index: {r.registered === true ? "registered" : "indexer will pick it up"})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
