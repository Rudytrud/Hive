import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { bondingProgressBps, decodeCurve, decodeVaultEvents, eventDiscriminator, INITIAL_REAL_TOKEN_RESERVES, isHivePaired, priceOf, tradeFromBalances, type TokenBalance } from "@hive/indexer";

const HIVE = new PublicKey(new Uint8Array(32).fill(7));
const CREATOR = new PublicKey(new Uint8Array(32).fill(9));

function curveBytes(o: { quote?: PublicKey; depth?: number; mayhem?: boolean; complete?: boolean; realToken?: bigint; short?: boolean }) {
  const b = Buffer.alloc(o.short ? 82 : 166);
  b.writeBigUInt64LE(1_000_000n, 8);
  b.writeBigUInt64LE(2_000_000n, 16);
  b.writeBigUInt64LE(o.realToken ?? INITIAL_REAL_TOKEN_RESERVES, 24);
  b.writeBigUInt64LE(5n, 32);
  b.writeBigUInt64LE(10n ** 15n, 40);
  b[48] = o.complete ? 1 : 0;
  CREATOR.toBuffer().copy(b, 49);
  b[81] = o.mayhem ? 1 : 0;
  if (!o.short) {
    (o.quote ?? HIVE).toBuffer().copy(b, 83);
    b[141] = o.depth ?? 1;
  }
  return b;
}

describe("curve decoding", () => {
  it("reads reserves, creator, quote mint and depth at the IDL offsets", () => {
    const c = decodeCurve(curveBytes({}));
    expect(c).toMatchObject({ virtualTokenReserves: 1_000_000n, virtualQuoteReserves: 2_000_000n, creator: CREATOR.toBase58(), quoteMint: HIVE.toBase58(), depth: 1, mayhem: false, complete: false });
    expect(isHivePaired(c, HIVE.toBase58())).toBe(true);
  });
  it("rejects SOL curves, deeper pairs and mayhem coins", () => {
    const hive = HIVE.toBase58();
    expect(isHivePaired(decodeCurve(curveBytes({ short: true })), hive)).toBe(false);
    expect(isHivePaired(decodeCurve(curveBytes({ depth: 2 })), hive)).toBe(false);
    expect(isHivePaired(decodeCurve(curveBytes({ mayhem: true })), hive)).toBe(false);
    expect(isHivePaired(decodeCurve(curveBytes({ quote: CREATOR })), hive)).toBe(false);
    expect(() => decodeCurve(Buffer.alloc(10))).toThrow();
  });
  it("derives bonding progress and integer prices", () => {
    expect(bondingProgressBps(decodeCurve(curveBytes({})))).toBe(0);
    expect(bondingProgressBps(decodeCurve(curveBytes({ realToken: INITIAL_REAL_TOKEN_RESERVES / 2n })))).toBe(5000);
    expect(bondingProgressBps(decodeCurve(curveBytes({ complete: true })))).toBe(10_000);
    expect(priceOf(3n, 2n)).toBe(1_500_000_000n);
    expect(priceOf(1n, 0n)).toBe(0n);
  });
});

describe("trade extraction", () => {
  const bal = (owner: string, mint: string, amount: string, i = 0): TokenBalance => ({ accountIndex: i, owner, mint, uiTokenAmount: { amount } });
  it("reads a buy and a sell from balance changes", () => {
    const buy = tradeFromBalances(
      [bal("curve", "T", "1000"), bal("curve", "H", "50"), bal("alice", "H", "100")],
      [bal("curve", "T", "700"), bal("curve", "H", "80"), bal("alice", "H", "69"), bal("alice", "T", "300")],
      "T", "H", "curve",
    );
    expect(buy).toEqual({ wallet: "alice", isBuy: true, tokenAmount: 300n, quoteAmount: 30n });
    const sell = tradeFromBalances(
      [bal("curve", "T", "700"), bal("curve", "H", "80"), bal("alice", "T", "300")],
      [bal("curve", "T", "800"), bal("curve", "H", "70"), bal("alice", "T", "200"), bal("alice", "H", "9")],
      "T", "H", "curve",
    );
    expect(sell).toEqual({ wallet: "alice", isBuy: false, tokenAmount: 100n, quoteAmount: 10n });
  });
  it("ignores transactions that are not swaps", () => {
    expect(tradeFromBalances([bal("curve", "T", "5")], [bal("curve", "T", "5")], "T", "H", "curve")).toBeNull();
    expect(tradeFromBalances([bal("curve", "T", "5"), bal("curve", "H", "5")], [bal("curve", "T", "9"), bal("curve", "H", "9")], "T", "H", "curve")).toBeNull();
  });
});

describe("vault events", () => {
  it("decodes Burned and CycleCommitted and skips noise", () => {
    const mint = new PublicKey(new Uint8Array(32).fill(3));
    const burned = Buffer.concat([eventDiscriminator("Burned"), Buffer.alloc(8), mint.toBuffer(), Buffer.alloc(8)]);
    burned.writeBigUInt64LE(4n, 8);
    burned.writeBigUInt64LE(999n, 48);
    const committed = Buffer.alloc(8 + 144);
    eventDiscriminator("CycleCommitted").copy(committed, 0);
    committed.writeBigUInt64LE(2n, 8);
    committed.fill(0xab, 16, 48);
    mint.toBuffer().copy(committed, 48);
    committed.writeBigUInt64LE(6000n, 8 + 136);
    const events = decodeVaultEvents(["Program log: hi", `Program data: ${burned.toString("base64")}`, `Program data: ${committed.toString("base64")}`, "Program data: AAAA"]);
    expect(events).toEqual([
      { type: "Burned", cycle: 4n, mint: mint.toBase58(), amount: 999n },
      { type: "CycleCommitted", id: 2n, snapshotHash: "ab".repeat(32), targets: [mint.toBase58()], budget: 6000n },
    ]);
  });
  it("decodes CycleAbandoned so an abandoned cycle is never shown as completed", () => {
    const p = Buffer.alloc(40);
    p.writeBigUInt64LE(7n, 0);
    p.writeBigUInt64LE(123n, 8);
    p.writeBigUInt64LE(5n, 16);
    const line = `Program data: ${Buffer.concat([eventDiscriminator("CycleAbandoned"), p]).toString("base64")}`;
    expect(decodeVaultEvents([line])).toEqual([{ type: "CycleAbandoned", id: 7n, hiveUnburned: 123n, childUnburned: [5n, 0n, 0n] }]);
  });
});
