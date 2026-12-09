import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAINNET_FEE_WALLET, feeWallet, readiness } from "@hive/config";
import { budgetOf, pack, planBurn, pooledBudget, spendable, type Job } from "../apps/web/lib/burn";
import { pairedShareholders } from "../apps/web/lib/genesis-config";
import { feeWalletProblems } from "../apps/web/lib/genesis";

const A = "CoinA11111111111111111111111111111111111111";
const B = "CoinB11111111111111111111111111111111111111";
const C = "CoinC11111111111111111111111111111111111111";

describe("burn split", () => {
  it("50% to $HIVE, the rest over the top 3 (2: 25% each, 1: 50%, 0: unspent), dust to $HIVE", () => {
    const three = planBurn(1001n, 3000n, [A, B, C]);
    expect(three.sol).toEqual({ hive: 500n + 0n, targets: [167n, 167n, 167n], unspent: 0n });
    expect(three.hive).toEqual({ hive: 1500n, targets: [500n, 500n, 500n], unspent: 0n });
    const dust = planBurn(1000n, 0n, [A, B, C]);
    expect(dust.sol.hive + dust.sol.targets.reduce((a, b) => a + b, 0n)).toBe(1000n);
    expect(dust.sol.hive).toBe(502n);
    expect(planBurn(1000n, 0n, [A, B]).sol.targets).toEqual([250n, 250n]);
    expect(planBurn(1000n, 0n, [A]).sol.targets).toEqual([500n]);
    const none = planBurn(1000n, 2000n, []);
    expect(none.sol).toEqual({ hive: 500n, targets: [], unspent: 500n });
    expect(none.hive).toEqual({ hive: 1000n, targets: [], unspent: 1000n });
  });
  it("suggested budget: 100% of $HIVE's fees, 20% of each coin's", () => {
    expect(budgetOf("hive", 10_000, 1000n, 0n)).toEqual({ budgetSol: 1000n, budgetHive: 0n });
    // BEE/HONEY: the fee wallet gets 100% of their fees, 20% of it counts.
    expect(budgetOf("coin", 10_000, 0n, 1000n)).toEqual({ budgetSol: 0n, budgetHive: 200n });
    // A site launch: the fee wallet gets only the 20% treasury share, all of it counts.
    expect(budgetOf("coin", 2000, 0n, 1000n)).toEqual({ budgetSol: 0n, budgetHive: 1000n });
    // Old 80/20 genesis coin where the fee wallet is the 80% creator: a quarter of what it receives (20% of the whole).
    expect(budgetOf("coin", 8000, 0n, 800n)).toEqual({ budgetSol: 0n, budgetHive: 200n });
    expect(budgetOf("coin", 10_000, -5000n, 0n)).toEqual({ budgetSol: 0n, budgetHive: 0n });
  });
  it("suggests the whole SOL vault and 20% of a shared $HIVE vault", () => {
    expect(pooledBudget("sol", 1_000n, 2000)).toEqual({ budgetSol: 1000n, budgetHive: 0n });
    expect(pooledBudget("hive", 1_000n, 2000)).toEqual({ budgetSol: 0n, budgetHive: 200n });
    expect(pooledBudget("other", 1_000n, 2000)).toEqual({ budgetSol: 0n, budgetHive: 0n });
    expect(pooledBudget("hive", -5n, 2000).budgetHive).toBe(0n);
  });
  it("keeps the SOL reserve", () => {
    expect(spendable(1_000n, 300n, null)).toBe(700n);
    expect(spendable(1_000n, 300n, 500n)).toBe(500n);
    expect(spendable(1_000n, 300n, 900n)).toBe(700n);
    expect(spendable(200n, 300n, 100n)).toBe(0n);
  });
  it("packs jobs into as few transactions as fit 1232 bytes", () => {
    const payer = Keypair.generate().publicKey;
    const ix = (n: number) => SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: n });
    const job = (k: number): Job => ({ label: `j${k}`, ixs: Array.from({ length: 6 }, (_, i) => ix(i + 1)), units: 1000, burns: { X: 1n } });
    const packed = pack(payer, Array.from({ length: 6 }, (_, k) => job(k)));
    expect(packed.length).toBeGreaterThan(1);
    expect(packed.length).toBeLessThan(6);
    expect(packed.reduce((a, j) => a + j.ixs.length, 0)).toBe(36);
    expect(packed.reduce((a, j) => a + j.burns.X, 0n)).toBe(6n);
  });
});

describe("fee wallet = dev wallet", () => {
  it("defaults to 73ko on mainnet only, and the site is live without a program", () => {
    expect(feeWallet({ NEXT_PUBLIC_SOLANA_NETWORK: "mainnet-beta", NEXT_PUBLIC_HIVE_FEE_WALLET: undefined })).toBe(DEFAULT_MAINNET_FEE_WALLET);
    expect(DEFAULT_MAINNET_FEE_WALLET).toBe("73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw");
    expect(feeWallet({ NEXT_PUBLIC_SOLANA_NETWORK: "devnet", NEXT_PUBLIC_HIVE_FEE_WALLET: undefined })).toBeUndefined();
    const w = Keypair.generate().publicKey.toBase58();
    expect(feeWallet({ NEXT_PUBLIC_SOLANA_NETWORK: "mainnet-beta", NEXT_PUBLIC_HIVE_FEE_WALLET: w })).toBe(w);
    const r = readiness({ NEXT_PUBLIC_SOLANA_NETWORK: "mainnet-beta", NEXT_PUBLIC_PRELAUNCH_MODE: false, NEXT_PUBLIC_HIVE_MINT: w, NEXT_PUBLIC_SOLANA_RPC_URL: "https://x" } as never);
    expect(r).toEqual({ mode: "live", blockers: [] });
  });
  it("one 100% shareholder when the fee wallet is the creator", () => {
    const me = Keypair.generate().publicKey;
    expect(pairedShareholders(me, me, 2000)).toEqual([{ address: me, shareBps: 10_000 }]);
    const other = Keypair.generate().publicKey;
    expect(pairedShareholders(me, other, 2000)).toEqual([{ address: me, shareBps: 8000 }, { address: other, shareBps: 2000 }]);
  });
  const conn = (owner: PublicKey | null, lamports: number) => ({ getAccountInfo: async () => (owner ? { owner, data: Buffer.alloc(0), executable: false, lamports } : null), getBalance: async () => lamports }) as never;
  it("the launch wallet itself passes; a PDA, an unfunded or a program-owned wallet do not", async () => {
    const creator = Keypair.generate().publicKey;
    const mint = Keypair.generate().publicKey;
    expect(await feeWalletProblems(conn(null, 0), creator, creator, mint)).toEqual([]);
    const pda = PublicKey.findProgramAddressSync([Buffer.from("vault")], SystemProgram.programId)[0];
    expect((await feeWalletProblems(conn(SystemProgram.programId, 10_000_000), pda, creator, mint)).join()).toMatch(/PDA/);
    expect((await feeWalletProblems(conn(null, 0), Keypair.generate().publicKey, creator, mint)).join()).toMatch(/at least 0.01 SOL/);
    expect((await feeWalletProblems(conn(Keypair.generate().publicKey, 10_000_000), Keypair.generate().publicKey, creator, mint)).join()).toMatch(/owned by program/);
  });
});
