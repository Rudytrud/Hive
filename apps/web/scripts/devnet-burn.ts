/**
 * DEVNET ONLY: runs /admin/burn's exact flow (lib/burn.ts + lib/burn-ranking.ts) with a throwaway keypair standing in
 * for the fee wallet (73ko...). Check -> claim (1 approval) -> buy and burn (1 approval) -> leftovers (1 optional).
 *   SOLANA_RPC_URL=<devnet> FEE_WALLET_KEYPAIR=keys/throwaway.json HIVE_MINT=<$HIVE> [DATABASE_URL=<index>] \
 *   [BURN_SOL=0.03] [BURN_HIVE=<whole $HIVE>] [RESERVE_SOL=0.05] [MIN_REAL_BUYERS=2] [EXTRA_MINTS=SYM:mint,...] [DRY=1] \
 *   pnpm exec tsx scripts/devnet-burn.ts
 * Without BURN_SOL / BURN_HIVE it uses the suggested budget (100% of $HIVE's fees + 20% of each coin's).
 */
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { createDb } from "@hive/database";
import { DEFAULT_RANKING_CONFIG } from "@hive/ranking";
import { BurnBuilder, fmt, pack, planBurn, sendBatch, sizeOf, spendable, type FeeSource } from "../lib/burn";
import { burnRanking } from "../lib/burn-ranking";
import { GENESIS_HASHES } from "../lib/genesis";

const need = (n: string) => process.env[n] || (() => { throw new Error(`${n} is not set`); })();
const units = (v: string, d: number) => {
  const [i, f = ""] = v.split(".");
  return BigInt(i || "0") * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d) || "0");
};
const link = (s: string) => `https://explorer.solana.com/tx/${s}?cluster=devnet`;

async function main() {
  const connection = new Connection(need("SOLANA_RPC_URL"), "confirmed");
  if ((await connection.getGenesisHash()) !== GENESIS_HASHES.devnet) throw new Error("devnet only. Refusing to run.");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need("FEE_WALLET_KEYPAIR"), "utf8"))));
  const hive = new PublicKey(need("HIVE_MINT"));
  const b = new BurnBuilder(connection, kp.publicKey, hive, 100);
  const signer = { publicKey: kp.publicKey, signAll: async (txs: import("@solana/web3.js").VersionedTransaction[]) => (txs.forEach((t) => t.sign([kp])), txs) };
  console.log(`fee wallet ${kp.publicKey.toBase58()}  $HIVE ${hive.toBase58()}`);

  // Ranking (same function as /api/admin/burn-ranking).
  const labels: Record<string, string> = { [hive.toBase58()]: "$HIVE" };
  let targets: string[] = [];
  const coins = new Map<string, string>();
  for (const p of (process.env.EXTRA_MINTS ?? "").split(",").filter(Boolean)) coins.set(p.split(":")[1], p.split(":")[0]);
  if (process.env.DATABASE_URL) {
    const db = createDb(process.env.DATABASE_URL);
    const r = await burnRanking(db, hive.toBase58(), await connection.getSlot("confirmed"), kp.publicKey.toBase58(), { ...DEFAULT_RANKING_CONFIG, minRealBuyers: Number(process.env.MIN_REAL_BUYERS ?? 2), minAgeSlots: 0 });
    for (const c of r.coins) coins.set(c.mint, c.symbol ?? c.mint.slice(0, 4));
    console.log(`ranking (snapshot ${r.snapshotHash.slice(0, 16)}, slot ${r.slot}, minRealBuyers ${r.config.minRealBuyers}, minAgeSlots ${r.config.minAgeSlots}):`);
    for (const row of r.rows) console.log(`  #${row.rank ?? "-"} $${row.symbol} ${row.mint}: real buyers ${row.realBuyers}, volume ${row.volume}, score ${row.score}, ${row.eligible ? "eligible" : row.why}`);
    for (const row of r.rows.filter((x) => x.eligible)) if (targets.length < 3 && (await b.canBuy(row.mint))) targets.push(row.mint);
  } else console.log("ranking: no DATABASE_URL, so no coin qualifies (the top-3 half is not spent)");
  for (const [m, s] of coins) labels[m] = `$${s}`;
  console.log(`targets: ${targets.map((t) => labels[t]).join(", ") || "none"}`);

  // Fee sources.
  const sources: FeeSource[] = [await b.feeSource(hive, "$HIVE")];
  for (const [m] of coins) sources.push(await b.feeSource(new PublicKey(m), labels[m]));
  for (const s of sources) console.log(`  claim ${s.label}: share ${s.shareBps / 100}%, pays ${fmt(s.solGain, 9, 9)} SOL + ${fmt(s.hiveGain, 6, 6)} $HIVE (wallet SOL change incl. fees/rent ${Number(s.solNet) / 1e9}), counts ${fmt(s.budgetSol, 9, 9)} SOL + ${fmt(s.budgetHive, 6, 6)} $HIVE${s.skipped ? ` (${s.skipped})` : ""}`);
  const sugSol = sources.reduce((a, s) => a + s.budgetSol, 0n);
  const sugHive = sources.reduce((a, s) => a + s.budgetHive, 0n);
  console.log(`suggested budget: ${fmt(sugSol, 9, 9)} SOL + ${fmt(sugHive, 6, 6)} $HIVE`);
  const dry = process.env.DRY === "1";

  const claims = pack(kp.publicKey, b.claimJobs(sources));
  console.log(`approval 1 (claim): ${claims.length} transaction(s): ${claims.map((j) => `${j.label} [${sizeOf(kp.publicKey, j, 0)} B]`).join(" | ") || "nothing owed"}`);
  if (!dry && claims.length) await sendBatch(connection, signer, claims, 0, (j, s) => console.log(`  ${j.label}: ${link(s)}`));

  const solBal = await b.solBalance();
  const hiveBal = await b.tokenBalance(hive);
  const sol = spendable(solBal, units(process.env.RESERVE_SOL ?? "0.05", 9), process.env.BURN_SOL ? units(process.env.BURN_SOL, 9) : sugSol);
  const wantHive = process.env.BURN_HIVE ? units(process.env.BURN_HIVE, 6) : sugHive;
  const hiveAmt = wantHive > hiveBal ? hiveBal : wantHive;
  const plan = planBurn(sol, hiveAmt, targets);
  console.log(`wallet ${fmt(solBal, 9, 6)} SOL, ${fmt(hiveBal, 6, 2)} $HIVE; burning with ${fmt(sol, 9, 9)} SOL + ${fmt(hiveAmt, 6, 6)} $HIVE`);
  console.log(`plan: $HIVE ${fmt(plan.sol.hive, 9, 9)} SOL + ${fmt(plan.hive.hive, 6, 6)} $HIVE; ${targets.map((t, i) => `${labels[t]} ${fmt(plan.sol.targets[i], 9, 9)} SOL + ${fmt(plan.hive.targets[i], 6, 6)} $HIVE`).join("; ")}; unspent ${fmt(plan.sol.unspent, 9, 9)} SOL + ${fmt(plan.hive.unspent, 6, 6)} $HIVE`);
  const jobs = pack(kp.publicKey, await b.burnJobs(plan, labels));
  console.log(`approval ${claims.length ? 2 : 1} (buy and burn): ${jobs.length} transaction(s):`);
  for (const j of jobs) console.log(`  [${sizeOf(kp.publicKey, j, 0)} B] ${j.label}; burns ${Object.entries(j.burns).map(([m, v]) => `${v} ${labels[m] ?? m}`).join(", ")}`);
  if (dry) {
    console.log("DRY=1: nothing signed after the checks.");
    process.exit(0);
  }
  const supplyBefore = Object.fromEntries(await Promise.all([hive.toBase58(), ...targets].map(async (m) => [m, BigInt((await connection.getTokenSupply(new PublicKey(m), "confirmed")).value.amount)] as const)));
  const sigs = await sendBatch(connection, signer, jobs, 0, (j, s) => console.log(`  ${j.label}: ${link(s)}`));
  const left = await b.leftoverJob(sigs, jobs);
  if (left) {
    console.log(`approval ${claims.length ? 3 : 2} (optional, slippage leftovers): ${left.label}: ${Object.entries(left.burns).map(([m, v]) => `${v} ${labels[m] ?? m}`).join(", ")}`);
    await sendBatch(connection, signer, [left], 0, (j, s) => console.log(`  ${j.label}: ${link(s)}`));
  } else console.log("no slippage leftovers");
  for (const [m, before] of Object.entries(supplyBefore)) {
    const after = BigInt((await connection.getTokenSupply(new PublicKey(m), "confirmed")).value.amount);
    console.log(`supply ${labels[m]}: ${before} -> ${after} (burned ${before - after})`);
  }
  console.log(`wallet after: ${fmt(await b.solBalance(), 9, 6)} SOL, ${fmt(await b.tokenBalance(hive), 6, 2)} $HIVE`);
  process.exit(0);
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
