import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RANKING_CONFIG, rank, type Snapshot } from "@hive/ranking";
import { hiveNeededForDevBuys, pairedShareholders, parseGenesisConfig, resolveUri, toBaseUnits } from "../apps/web/lib/genesis-config";
import { runGenesis, type GenesisState } from "../apps/web/lib/genesis";

const shipped = JSON.parse(readFileSync(new URL("../config/genesis-paired-tokens.json", import.meta.url), "utf8"));

describe("genesis config", () => {
  it("ships Bee/BEE and Honey/HONEY", () => {
    const c = parseGenesisConfig(shipped);
    expect(c.pairedTokens.map((t) => [t.name, t.symbol])).toEqual([["Bee", "BEE"], ["Honey", "HONEY"]]);
    expect(c.pairedTokens.every((t) => t.placeholderMetadata)).toBe(true);
  });
  it("accepts any number of tokens, including none", () => {
    expect(parseGenesisConfig({ pairedTokens: [] }).pairedTokens).toHaveLength(0);
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `T${i}`, symbol: `T${i}`, uri: "/x.json" }));
    expect(parseGenesisConfig({ pairedTokens: many }).pairedTokens).toHaveLength(5);
  });
  it("defaults dev buy to 0 and fee share to 20%", () => {
    const t = parseGenesisConfig({ pairedTokens: [{ name: "A", symbol: "A", uri: "/a.json" }] }).pairedTokens[0];
    expect([t.devBuyHive, t.treasuryShareBps]).toEqual(["0", 2000]);
  });
  it.each([
    ["duplicate ticker", { pairedTokens: [{ name: "A", symbol: "AA", uri: "/a" }, { name: "B", symbol: "aa", uri: "/b" }] }],
    ["reuses $HIVE ticker", { hive: { name: "Hive", symbol: "HIVE", uri: "/h" }, pairedTokens: [{ name: "A", symbol: "hive", uri: "/a" }] }],
    ["bad uri", { pairedTokens: [{ name: "A", symbol: "A", uri: "http://insecure" }] }],
    ["bad amount", { pairedTokens: [{ name: "A", symbol: "A", uri: "/a", devBuyHive: "-1" }] }],
    ["too many decimals", { pairedTokens: [{ name: "A", symbol: "A", uri: "/a", devBuyHive: "1.1234567" }] }],
    ["bps over 100%", { pairedTokens: [{ name: "A", symbol: "A", uri: "/a", treasuryShareBps: 10001 }] }],
    ["symbol with spaces", { pairedTokens: [{ name: "A", symbol: "A B", uri: "/a" }] }],
  ])("rejects %s", (_n, cfg) => {
    expect(() => parseGenesisConfig(cfg)).toThrow(/Invalid genesis config/);
  });
  it("converts amounts and resolves uris", () => {
    expect(toBaseUnits("1.5", 6)).toBe(1_500_000n);
    expect(toBaseUnits("0", 6)).toBe(0n);
    expect(toBaseUnits("0.05", 9)).toBe(50_000_000n);
    expect(resolveUri("/genesis/bee.json", "https://x.app/")).toBe("https://x.app/genesis/bee.json");
    expect(resolveUri("https://y/z.json", undefined)).toBe("https://y/z.json");
    expect(() => resolveUri("/a.json", undefined)).toThrow(/relative/);
  });
  it("sums the $HIVE the dev buys need, slippage included", () => {
    const c = parseGenesisConfig({ pairedTokens: [{ name: "A", symbol: "A", uri: "/a", devBuyHive: "100" }, { name: "B", symbol: "B", uri: "/b", devBuyHive: "50" }] });
    expect(hiveNeededForDevBuys(c, 3)).toBe(154_500_000n);
  });
  it("drops a zero-bps fee-share holder", () => {
    expect(pairedShareholders("c", "v", 2000)).toEqual([{ address: "c", shareBps: 8000 }, { address: "v", shareBps: 2000 }]);
    expect(pairedShareholders("c", "v", 0)).toEqual([{ address: "c", shareBps: 10000 }]);
    expect(pairedShareholders("c", "v", 10000)).toEqual([{ address: "v", shareBps: 10000 }]);
  });
});

describe("two paired coins fill two of three top-3 slots", () => {
  const snap = (mints: string[]): Snapshot => ({
    version: 1, strategy: "buyers-volume-v1", hiveMint: "H", takenAtSlot: 1000, windowStartSlot: 0,
    tokens: mints.map((mint, k) => ({ mint, quoteMint: "H", depth: 1, mayhem: false, creator: "c", createdAtSlot: 1, lastIndexedSlot: 1000, flows: Array.from({ length: 3 + k }, (_, i) => ({ wallet: `w${i}`, bought: "1000", sold: "0" })) })),
  });
  it("ranking returns two targets, not three", () => {
    const r = rank(snap(["BEE", "HONEY"]), { ...DEFAULT_RANKING_CONFIG, minRealBuyers: 2, minBuyerNetQuote: 1n, minAgeSlots: 0 });
    expect(r.targets).toHaveLength(2);
  });
});

describe("runGenesis idempotency", () => {
  const hive = Keypair.generate().publicKey;
  const creator = Keypair.generate();
  const vault = Keypair.generate().publicKey;
  const cfg = parseGenesisConfig(shipped);
  const landed = (n: number) => ({ signature: `sig${n}`, lastValidBlockHeight: 10 });
  const state = (): GenesisState => {
    const coins: GenesisState["coins"] = {};
    cfg.pairedTokens.forEach((t, i) => {
      const kp = Keypair.generate();
      coins[`paired:${t.symbol}`] = { role: "paired", name: t.name, symbol: t.symbol, uri: "https://x/y.json", mint: kp.publicKey.toBase58(), mintSecret: Array.from(kp.secretKey), create: landed(i * 2), feeShare: landed(i * 2 + 1) };
    });
    return { version: 1, genesisHash: "G", creator: creator.publicKey.toBase58(), hiveMint: hive.toBase58(), coins };
  };

  it("a finished run sends nothing and reports both coins as existing", async () => {
    const send = vi.fn();
    const connection: any = {
      getGenesisHash: async () => "G",
      getAccountInfo: async (k: PublicKey) => (k.equals(hive) ? { owner: new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"), data: Buffer.alloc(0), lamports: 1, executable: false } : null),
      getSignatureStatuses: async (sigs: string[]) => ({ value: sigs.map(() => ({ err: null, confirmationStatus: "confirmed" })) }),
      sendRawTransaction: send,
    };
    let saved = state();
    const rows = await runGenesis({ connection, signer: { publicKey: creator.publicKey, signAll: async (t) => t }, config: cfg, vault, store: { load: () => saved, save: (s) => (saved = s) }, existingHiveMint: hive });
    expect(send).not.toHaveBeenCalled();
    expect(rows.map((r) => [r.symbol, r.status])).toEqual([["BEE", "existed"], ["HONEY", "existed"]]);
  });

  it("refuses state saved for another wallet or cluster", async () => {
    const connection: any = { getGenesisHash: async () => "OTHER" };
    await expect(runGenesis({ connection, signer: { publicKey: creator.publicKey, signAll: async (t) => t }, config: cfg, vault, store: { load: () => state(), save: () => {} }, existingHiveMint: hive })).rejects.toThrow(/another cluster or wallet/);
  });

  it("refuses to run without a $HIVE mint or a hive entry", async () => {
    const connection: any = { getGenesisHash: async () => "G" };
    await expect(runGenesis({ connection, signer: { publicKey: creator.publicKey, signAll: async (t) => t }, config: { pairedTokens: [] }, vault, store: { load: () => null, save: () => {} } })).rejects.toThrow(/no `hive` entry/);
  });
});
