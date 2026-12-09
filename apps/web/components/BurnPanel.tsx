"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useState } from "react";
import { allocate } from "@hive/shared";
import type { BurnRanking } from "@/lib/burn-ranking";
import type { FeeSource, Job } from "@/lib/burn";

type Ranking = (Omit<BurnRanking, "canonicalJson"> & { available: true }) | { available: false; reason: string };
const q = (network: string) => (network === "mainnet-beta" ? "" : `?cluster=${network}`);
const toUnits = (v: string, d: number): bigint | null => {
  const t = v.trim();
  if (!/^\d*(\.\d*)?$/.test(t) || t === "" || t === ".") return null;
  const [i, f = ""] = t.split(".");
  return BigInt(i || "0") * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d) || "0");
};
const short = (m: string) => `${m.slice(0, 4)}…${m.slice(-4)}`;

/**
 * Owner-only buyback and burn (see lib/burn.ts). Everything is built in the browser for the connected wallet, which must be
 * the fee wallet; the page holds no key and the server only serves the (public) ranking.
 */
export function BurnPanel({ network, hiveMint, feeWallet, treasuryShareBps, genesisCoins = [] }: { network: string; hiveMint: string | null; feeWallet: string | null; treasuryShareBps: number; genesisCoins?: { mint: string; symbol: string }[] }) {
  const { connection } = useConnection();
  const { publicKey, signAllTransactions } = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [ranking, setRanking] = useState<Ranking | null>(null);
  const [sources, setSources] = useState<FeeSource[] | null>(null);
  const [balances, setBalances] = useState<{ sol: bigint; hive: bigint } | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [solIn, setSolIn] = useState("");
  const [hiveIn, setHiveIn] = useState("");
  const [reserveIn, setReserveIn] = useState("0.05");
  const [slippageIn, setSlippageIn] = useState("1");
  const [prepared, setPrepared] = useState<Job[] | null>(null);
  const [landed, setLanded] = useState<{ sigs: string[]; jobs: Job[] } | null>(null);
  const [targetNote, setTargetNote] = useState<string | null>(null);

  const mainnet = network === "mainnet-beta";
  const wrongWallet = publicKey && feeWallet && publicKey.toBase58() !== feeWallet;
  const blockers = [
    ...(!hiveMint ? ["NEXT_PUBLIC_HIVE_MINT is not set."] : []),
    ...(!feeWallet ? ["The fee wallet is not configured (NEXT_PUBLIC_HIVE_FEE_WALLET)."] : []),
    ...(wrongWallet ? [`Connect the fee wallet ${feeWallet} (connected: ${publicKey!.toBase58()}). Only it can claim and burn its fees here.`] : []),
    ...(publicKey && !signAllTransactions ? ["This wallet cannot sign several transactions at once. Use Phantom, Solflare or Backpack."] : []),
  ];
  const ok = !!publicKey && blockers.length === 0;
  const add = (l: string) => setLog((x) => [...x, l]);
  const slippageBps = Math.round(Number(slippageIn) * 100);

  async function builder() {
    const { BurnBuilder } = await import("@/lib/burn");
    return new BurnBuilder(connection, publicKey!, new PublicKey(hiveMint!), Number.isFinite(slippageBps) && slippageBps > 0 && slippageBps <= 2000 ? slippageBps : 100);
  }
  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    setError(/reject|denied|cancel/i.test(msg) ? "You declined in your wallet. Nothing was sent for that approval." : msg);
  };

  /** Read-only: ranking, what each fee distribution would pay now, balances, suggested budget. */
  async function check() {
    if (!ok) return;
    setBusy("Checking…");
    setError(null);
    setPrepared(null);
    try {
      const b = await builder();
      const r = (await fetch("/api/admin/burn-ranking", { cache: "no-store" }).then((x) => x.json()).catch(() => ({ available: false, reason: "The ranking could not be loaded." }))) as Ranking;
      setRanking(r);
      const lab: Record<string, string> = { [hiveMint!]: "$HIVE" };
      const coins = new Map<string, string>();
      coins.set(hiveMint!, "$HIVE");
      // Configured mints (BEE, HONEY) count even when this browser never ran a launch.
      for (const c of genesisCoins) if (c.mint !== hiveMint) coins.set(c.mint, `$${c.symbol.replace(/^\$/, "")}`);
      try {
        const st = JSON.parse(localStorage.getItem(`hive-genesis:${network}:${publicKey!.toBase58()}`) ?? "null") as { coins?: Record<string, { mint: string; symbol: string }> } | null;
        for (const c of Object.values(st?.coins ?? {})) if (c.mint !== hiveMint && !coins.has(c.mint)) coins.set(c.mint, `$${c.symbol.replace(/^\$/, "")}`);
      } catch {}
      if (r.available) for (const c of r.coins) coins.set(c.mint, c.symbol ? `$${c.symbol.replace(/^\$/, "")}` : coins.get(c.mint) ?? short(c.mint));
      for (const [m, s] of coins) lab[m] = s;
      setLabels(lab);
      const hivePk = new PublicKey(hiveMint!);
      const list = await b.claimSources([...coins].map(([mint, label]) => ({ mint: new PublicKey(mint), label })), treasuryShareBps);
      setSources(list);
      const featuredBuy: string[] = [];
      const otherQuoted: string[] = [];
      for (const c of genesisCoins) {
        if (c.mint === hiveMint) continue;
        const quote = await b.curveQuote(new PublicKey(c.mint));
        if (!quote) continue;
        if (quote.equals(hivePk)) {
          if (await b.canBuy(c.mint)) featuredBuy.push(c.mint);
        } else otherQuoted.push(lab[c.mint] ?? c.symbol);
      }
      const otherNote = otherQuoted.length ? `${otherQuoted.join(" and ")} ${otherQuoted.length === 1 ? "is" : "are"} not quoted in $HIVE, so the buy route (SOL to $HIVE to the coin) does not apply.` : "";
      const [sol, hive] = await Promise.all([b.solBalance(), b.tokenBalance(new PublicKey(hiveMint!))]);
      setBalances({ sol, hive });
      const { fmt } = await import("@/lib/burn");
      const sugSol = list.reduce((s, x) => s + x.budgetSol, 0n);
      const sugHive = list.reduce((s, x) => s + x.budgetHive, 0n);
      setSolIn(fmt(sugSol, 9, 6));
      setHiveIn(fmt(sugHive, 6, 6));
      // Top 3 among eligible coins that can be bought right now, in rank order.
      // Featured coins quoted in $HIVE use the same buy route (SOL -> $HIVE -> coin).
      // With no trade index, they are the targets until a rank exists.
      const t: string[] = [];
      if (r.available) for (const row of r.rows.filter((x) => x.eligible)) if (t.length < 3 && (await b.canBuy(row.mint))) t.push(row.mint);
      if (!r.available) {
        setTargets(featuredBuy.slice(0, 3));
        const indexed = featuredBuy.length ? "The trade index is not recording yet, so there is no ranked top 3. These coins are quoted in $HIVE and can be bought with SOL, through $HIVE, until the index has trades." : "";
        setTargetNote([indexed, otherNote].filter(Boolean).join(" ") || null);
      } else {
        setTargets(t);
        const missing = featuredBuy.filter((m) => !r.rows.some((row) => row.mint === m));
        const missingNote = missing.length ? `${missing.map((m) => lab[m]).join(" and ")} ${missing.length === 1 ? "is" : "are"} quoted in $HIVE but not in the trade index yet, so the rank does not include them.` : "";
        setTargetNote([missingNote, otherNote].filter(Boolean).join(" ") || null);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function claim() {
    if (!ok || !sources) return;
    setBusy("Approval: claim fees. Check your wallet…");
    setError(null);
    try {
      const b = await builder();
      const { pack, sendBatch } = await import("@/lib/burn");
      const jobs = pack(publicKey!, b.claimJobs(sources));
      await sendBatch(connection, { publicKey: publicKey!, signAll: (t) => signAllTransactions!(t) }, jobs, mainnet ? 100_000 : 0, (j, s) => add(`${j.label}: ${s}`));
      const [sol, hive] = await Promise.all([b.solBalance(), b.tokenBalance(new PublicKey(hiveMint!))]);
      setBalances({ sol, hive });
      setSources(sources.map((s) => ({ ...s, ixs: [], skipped: s.ixs.length ? "claimed" : s.skipped })));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  const solWanted = toUnits(solIn, 9);
  const hiveWanted = toUnits(hiveIn, 6);
  const reserve = toUnits(reserveIn, 9) ?? 0n;
  const pendingClaims = sources?.filter((s) => s.ixs.length) ?? [];

  async function prepare() {
    if (!ok || !balances || solWanted === null || hiveWanted === null) return;
    setBusy("Building transactions…");
    setError(null);
    try {
      const { pack, planBurn, spendable } = await import("@/lib/burn");
      const sol = spendable(balances.sol, reserve, solWanted);
      const hive = hiveWanted > balances.hive ? balances.hive : hiveWanted;
      const b = await builder();
      const jobs = pack(publicKey!, await b.burnJobs(planBurn(sol, hive, targets), labels), mainnet ? 100_000 : 0);
      setPrepared(jobs);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function burn(jobs: Job[]) {
    if (!ok) return;
    setBusy("Approval: buy and burn. Check your wallet…");
    setError(null);
    try {
      const { sendBatch } = await import("@/lib/burn");
      const sigs = await sendBatch(connection, { publicKey: publicKey!, signAll: (t) => signAllTransactions!(t) }, jobs, mainnet ? 100_000 : 0, (j, s) => add(`${j.label}: ${s}`));
      setLanded({ sigs, jobs });
      setPrepared(null);
      const b = await builder();
      const [sol, hive] = await Promise.all([b.solBalance(), b.tokenBalance(new PublicKey(hiveMint!))]);
      setBalances({ sol, hive });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function burnLeftovers() {
    if (!landed) return;
    const b = await builder();
    const job = await b.leftoverJob(landed.sigs, landed.jobs);
    if (!job) return add("No slippage leftovers to burn.");
    await burn([job]);
    setLanded(null);
  }

  const plan = (() => {
    if (!balances || solWanted === null || hiveWanted === null) return null;
    const free = balances.sol > reserve ? balances.sol - reserve : 0n;
    const sol = solWanted > free ? free : solWanted;
    const hive = hiveWanted > balances.hive ? balances.hive : hiveWanted;
    return { s: allocate(sol, targets.length), h: allocate(hive, targets.length) };
  })();
  const fmtU = (v: bigint, d: number) => (Number(v) / 10 ** d).toLocaleString(undefined, { maximumFractionDigits: d === 9 ? 6 : 2 });
  const approvals = (pendingClaims.length ? 1 : 0) + 1;

  return (
    <div className="card max-w-[860px] px-7 py-6">
      <p className={`text-sm font-semibold ${mainnet ? "text-danger" : "text-muted"}`}>Network: {network}{mainnet ? " (real SOL)" : ""}</p>
      <p className="mt-1 text-sm">Fee wallet: <code className="break-all">{feeWallet ?? "not set"}</code>. $HIVE: <code className="break-all">{hiveMint ?? "not set"}</code></p>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[0.9375rem] leading-relaxed">
        <li><strong>Check</strong>: reads the creator vaults for $HIVE, BEE and HONEY, your balances and the buy targets. Nothing is signed.</li>
        <li><strong>Claim</strong> (1 approval, only if something is owed): Pump fee distributions to your wallet.</li>
        <li><strong>Buy and burn</strong> (1 approval for all its transactions): 50% buys and burns $HIVE; 50% buys and burns the top 3 (2 coins: 25% each; 1 coin: 50%; none: that half is not spent).</li>
        <li>Optional: <strong>burn slippage leftovers</strong> (1 small approval). Each swap burns its guaranteed minimum; the extra it got stays until you burn it here.</li>
      </ol>
      {blockers.map((b) => <p key={b} className="mt-2 text-sm text-danger">{b}</p>)}
      <div className="mt-4 flex flex-wrap gap-3">
        <button className="btn btn-ghost" disabled={!ok || !!busy} onClick={check}>Check</button>
      </div>

      {sources && (
        <>
          <h2 className="mt-6 text-base font-semibold">Creator fees you can claim now</h2>
          <table className="mt-2 w-full text-sm">
            <thead><tr className="text-left text-muted"><th>Coin</th><th>Your share</th><th>Pays you</th><th>Counts toward burn</th><th /></tr></thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.mint}>
                  <td>{s.label}</td>
                  <td>{s.pooled ? "one vault" : s.shareBps ? `${s.shareBps / 100}%` : "—"}</td>
                  <td>{s.solGain > 0n ? `${fmtU(s.solGain, 9)} SOL ` : ""}{s.hiveGain > 0n ? `${fmtU(s.hiveGain, 6)} $HIVE` : ""}</td>
                  <td>{s.budgetSol > 0n ? `${fmtU(s.budgetSol, 9)} SOL ` : ""}{s.budgetHive > 0n ? `${fmtU(s.budgetHive, 6)} $HIVE` : ""}{s.pooled ? " (suggested, editable below)" : s.kind === "hive" ? " (100%)" : s.shareBps ? ` (${Math.min(s.shareBps, treasuryShareBps) / 100}% of the coin's fees)` : ""}</td>
                  <td className="text-muted">{s.skipped ?? s.note ?? (s.solNet < 0n ? `claim costs ${fmtU(-s.solNet, 9)} SOL net (fee, rent)` : "")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">Suggested budget, which you can edit below: 100% of the SOL creator vault ($HIVE&apos;s fees, when $HIVE is quoted in SOL) and {treasuryShareBps / 100}% of a shared $HIVE vault. Coins with no fee-sharing config pay one vault per quote mint, so those rows are a total, not a per-coin split. Fees already claimed are not in the vault: raise the amounts if you want to burn more.</p>
          {pendingClaims.length > 0 && <button className="btn btn-primary mt-3" disabled={!!busy} onClick={claim}>Claim ({pendingClaims.length} coin{pendingClaims.length > 1 ? "s" : ""}, 1 approval)</button>}
        </>
      )}

      {ranking && (
        <>
          <h2 className="mt-6 text-base font-semibold">Top 3 (rule buyers-volume-v1, last ~24 h of trades)</h2>
          {!ranking.available ? (
            <p className="mt-1 text-sm text-muted">{ranking.reason}</p>
          ) : (
            <>
              <p className="mt-1 text-xs text-muted">A real buyer is a wallet other than the creator (and other than this fee wallet) whose net $HIVE buys reach {ranking.config.minBuyerNetQuote} base units. Score = real buyers × √(volume, capped per buyer). Eligible: quoted in $HIVE, not Mayhem, at least {ranking.config.minAgeSlots} slots old, at least {ranking.config.minRealBuyers} real buyers. Snapshot {ranking.snapshotHash.slice(0, 12)}… at slot {ranking.slot}.</p>
              <table className="mt-2 w-full text-sm">
                <thead><tr className="text-left text-muted"><th>#</th><th>Coin</th><th>Real buyers</th><th>Score</th><th>Status</th></tr></thead>
                <tbody>
                  {ranking.rows.map((r) => (
                    <tr key={r.mint} className={targets.includes(r.mint) ? "font-semibold" : ""}>
                      <td>{r.rank ?? "—"}</td>
                      <td>{r.symbol ? `$${r.symbol}` : short(r.mint)}</td>
                      <td>{r.realBuyers}</td>
                      <td>{r.score}</td>
                      <td>{targets.includes(r.mint) ? `selected (#${targets.indexOf(r.mint) + 1})` : r.eligible ? (r.selected ? "top 3 but cannot be bought now" : "eligible, not in top 3") : r.why}</td>
                    </tr>
                  ))}
                  {ranking.rows.length === 0 && <tr><td colSpan={5} className="text-muted">No launchpad coins indexed.</td></tr>}
                </tbody>
              </table>
            </>
          )}
          {targetNote && <p className="mt-2 text-sm text-muted">{targetNote}</p>}
        </>
      )}

      {balances && (
        <>
          <h2 className="mt-6 text-base font-semibold">Amount to burn</h2>
          <p className="mt-1 text-sm">Wallet: {fmtU(balances.sol, 9)} SOL, {fmtU(balances.hive, 6)} $HIVE.</p>
          <div className="mt-2 grid max-w-[520px] grid-cols-2 gap-3 text-sm">
            <label>SOL to spend<input className="field mt-1" value={solIn} onChange={(e) => { setSolIn(e.target.value); setPrepared(null); }} /></label>
            <label>$HIVE to use (from fees)<input className="field mt-1" value={hiveIn} onChange={(e) => { setHiveIn(e.target.value); setPrepared(null); }} /></label>
            <label>SOL reserve (never spent)<input className="field mt-1" value={reserveIn} onChange={(e) => { setReserveIn(e.target.value); setPrepared(null); }} /></label>
            <label>Max slippage %<input className="field mt-1" value={slippageIn} onChange={(e) => { setSlippageIn(e.target.value); setPrepared(null); }} /></label>
          </div>
          {plan && (
            <ul className="mt-3 list-disc pl-5 text-sm leading-relaxed">
              <li>$HIVE: buy with {fmtU(plan.s.hive, 9)} SOL and burn; burn {fmtU(plan.h.hive, 6)} $HIVE</li>
              {targets.map((t, i) => (
                <li key={t}>#{i + 1} {labels[t] ?? short(t)}: buy with {fmtU(plan.s.targets[i], 9)} SOL and {fmtU(plan.h.targets[i], 6)} $HIVE, burn it</li>
              ))}
              {targets.length === 0 && <li>No coin qualifies: {fmtU(plan.s.carried, 9)} SOL and {fmtU(plan.h.carried, 6)} $HIVE (the top-3 half) stay in your wallet.</li>}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">Approvals: {approvals}{pendingClaims.length ? " (claim, then buy and burn)" : " (buy and burn)"}, plus 1 optional for leftovers. {pendingClaims.length ? "Claim first: the buy-and-burn transactions are built from your balance after the claim." : ""}</p>
          <button className="btn btn-ghost mt-3" disabled={!!busy || solWanted === null || hiveWanted === null || pendingClaims.length > 0} onClick={prepare}>Prepare buy and burn</button>
          {prepared && (
            <div className="mt-3 text-sm">
              <p className="font-semibold">{prepared.length} transaction{prepared.length > 1 ? "s" : ""}, 1 approval:</p>
              <ol className="list-decimal pl-5">{prepared.map((j) => <li key={j.label}>{j.label}</li>)}</ol>
              <button className="btn btn-primary mt-3" disabled={!!busy} onClick={() => burn(prepared)}>Approve and burn</button>
            </div>
          )}
          {landed && <button className="btn btn-ghost mt-3" disabled={!!busy} onClick={() => burnLeftovers().catch(fail)}>Burn slippage leftovers (1 approval)</button>}
        </>
      )}
      {busy && <p className="mt-4 text-sm">{busy}</p>}
      {error && <p className="mt-4 text-sm text-danger" role="alert">{error}</p>}
      {log.length > 0 && (
        <ul className="mt-4 space-y-1 text-xs">
          {log.map((l) => {
            const sig = l.split(": ").pop()!;
            return <li key={l}>{l.slice(0, l.length - sig.length)}<a href={`https://explorer.solana.com/tx/${sig}${q(network)}`} target="_blank" rel="noreferrer" className="break-all">{sig}</a></li>;
          })}
        </ul>
      )}
    </div>
  );
}
