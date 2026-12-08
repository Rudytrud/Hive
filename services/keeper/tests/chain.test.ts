import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, type AccountInfo, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_AMM_PROGRAM_ID, canonicalPumpPoolPda } from "@pump-fun/pump-sdk/swap";
import { CONFIG_OFFSETS, POOL_CASHBACK_OFFSET, SolanaChainClient } from "../src/chain";

const PUMP = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const program = Keypair.generate().publicKey;
const hive = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;

function acct(owner: PublicKey, data: Buffer): AccountInfo<Buffer> {
  return { owner, data, lamports: 1_000_000, executable: false, rentEpoch: 0 };
}

/** A client whose RPC is an in-memory account map. */
function client(accounts: Map<string, AccountInfo<Buffer>>) {
  const c = new SolanaChainClient("http://127.0.0.1:1", program, hive, Keypair.generate(), 3);
  const sent: TransactionInstruction[][] = [];
  const conn = {
    getAccountInfo: async (k: PublicKey) => accounts.get(k.toBase58()) ?? null,
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => accounts.get(k.toBase58()) ?? null),
  };
  Object.assign(c as unknown as Record<string, unknown>, { conn, send: async (ixs: TransactionInstruction[]) => (sent.push(ixs), "sig") });
  return { c, sent };
}

function graduated(cashback: boolean) {
  const accounts = new Map<string, AccountInfo<Buffer>>();
  const curve = PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), coin.toBuffer()], PUMP)[0];
  const curveData = Buffer.alloc(150);
  curveData[48] = 1; // complete
  accounts.set(curve.toBase58(), acct(PUMP, curveData));
  const pool = Buffer.alloc(300);
  Keypair.generate().publicKey.toBuffer().copy(pool, 139);
  Keypair.generate().publicKey.toBuffer().copy(pool, 171);
  pool[POOL_CASHBACK_OFFSET] = cashback ? 1 : 0;
  accounts.set(canonicalPumpPoolPda(coin, hive).toBase58(), acct(PUMP_AMM_PROGRAM_ID, pool));
  const config = PublicKey.findProgramAddressSync([Buffer.from("config")], program)[0];
  const cfg = Buffer.alloc(700);
  cfg[CONFIG_OFFSETS.pumpswapEnabled] = 1;
  accounts.set(config.toBase58(), acct(program, cfg));
  return accounts;
}

describe("PumpSwap pre-checks", () => {
  it("skips a graduated target whose pool is a cashback pool (v2 buys are rejected there)", async () => {
    expect(await client(graduated(true)).c.canBuyTarget(coin.toBase58())).toBe(false);
  });
  it("buys a graduated target through a normal pool", async () => {
    expect(await client(graduated(false)).c.canBuyTarget(coin.toBase58())).toBe(true);
  });

  const recipients = [Keypair.generate().publicKey, Keypair.generate().publicKey, PublicKey.default];
  const atas = recipients.map((r) => getAssociatedTokenAddressSync(hive, r, true, TOKEN_PROGRAM_ID));
  const buyWith = (slotAta: PublicKey) => ({ programId: PUMP_AMM_PROGRAM_ID, data: Buffer.alloc(0), keys: [{ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true }, { pubkey: slotAta, isSigner: false, isWritable: true }] }) as TransactionInstruction;
  const pick = (c: SolanaChainClient, buy: TransactionInstruction) =>
    (c as unknown as { useExistingBuybackAta: (b: TransactionInstruction, r: PublicKey[], q: PublicKey, p: PublicKey) => Promise<void> }).useExistingBuybackAta(buy, recipients, hive, TOKEN_PROGRAM_ID);

  it("points the buyback fee leg at a recipient ATA that already exists", async () => {
    const accounts = new Map([[atas[1].toBase58(), acct(TOKEN_PROGRAM_ID, Buffer.alloc(165))]]);
    const { c, sent } = client(accounts);
    const buy = buyWith(atas[0]);
    await pick(c, buy);
    expect(buy.keys[1].pubkey.equals(atas[1])).toBe(true);
    expect(sent).toHaveLength(0);
  });
  it("creates the recipient's quote ATA (keeper pays) when none exists", async () => {
    const { c, sent } = client(new Map());
    const buy = buyWith(atas[1]);
    await pick(c, buy);
    expect(buy.keys[1].pubkey.equals(atas[0])).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0][0].keys[1].pubkey.equals(atas[0])).toBe(true);
  });

  it("sizes a buy to max_impact_bps of the effective quote reserve (2% headroom)", async () => {
    const accounts = graduated(false);
    const curve = PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), coin.toBuffer()], PUMP)[0];
    const live = Buffer.alloc(150);
    live.writeBigUInt64LE(1_000_000_000n, 16); // 1 SOL-equivalent virtual quote reserve, curve live
    accounts.set(curve.toBase58(), acct(PUMP, live));
    const config = PublicKey.findProgramAddressSync([Buffer.from("config")], program)[0];
    accounts.get(config.toBase58())!.data.writeUInt16LE(2500, CONFIG_OFFSETS.maxImpactBps);
    const { c } = client(accounts);
    expect(await c.clampToImpact(coin, hive, 10n ** 12n)).toBe(245_000_000n);
    expect(await c.clampToImpact(coin, hive, 1_000n)).toBe(1_000n);
  });
});
