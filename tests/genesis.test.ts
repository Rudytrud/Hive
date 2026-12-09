import { readFileSync, statSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RANKING_CONFIG, rank, type Snapshot } from "@hive/ranking";
import { hiveNeededForDevBuys, pairedShareholders, parseGenesisConfig, resolveUri, toBaseUnits } from "../apps/web/lib/genesis-config";
import { genesisFeeCoins, hiveMintAddress, HIVE_MINT_FALLBACK, launchedCoins, unseenLaunched } from "../apps/web/lib/featured";
import { feeSharingConfigPda, PUMP_SDK } from "@pump-fun/pump-sdk";
import { base58, GENESIS_HASHES, genesisPreflight, runGenesis, SOL_PER_COIN, type GenesisState } from "../apps/web/lib/genesis";
import { checkHiveMint, hiveFeeStatus, HiveMintError } from "../apps/web/lib/hive-mint";

const shipped = JSON.parse(readFileSync(new URL("../config/genesis-paired-tokens.json", import.meta.url), "utf8"));

describe("genesis config", () => {
  it("ships Bee/BEE and Honey/HONEY", () => {
    const c = parseGenesisConfig(shipped);
    expect(c.pairedTokens.map((t) => [t.name, t.symbol])).toEqual([["Bee", "BEE"], ["Honey", "HONEY"]]);
    expect(c.pairedTokens.every((t) => !t.placeholderMetadata)).toBe(true);
    expect(c.pairedTokens.map((t) => [t.uri, t.devBuySol, t.devBuyHive, t.treasuryShareBps])).toEqual([
      ["https://hivelaunch.fun/genesis/bee.json", "0.5", "0", 2000],
      ["https://hivelaunch.fun/genesis/honey.json", "0.5", "0", 2000],
    ]);
    expect(c.pairedTokens.map((t) => [t.symbol, t.mint, t.image])).toEqual([
      ["BEE", "3YsyhXbTPZV9nZcftdYHfRisGQBohc2vXbJQu4uwpump", "/genesis/bee.png"],
      ["HONEY", "CGmW7SEMccuRshtnHT1E3uCu73uCWN4GfNmV7o5bpump", "/genesis/honey.png"],
    ]);
    expect(launchedCoins(c)).toEqual([
      { name: "Bee", symbol: "BEE", mint: "3YsyhXbTPZV9nZcftdYHfRisGQBohc2vXbJQu4uwpump", image: "/genesis/bee.png" },
      { name: "Honey", symbol: "HONEY", mint: "CGmW7SEMccuRshtnHT1E3uCu73uCWN4GfNmV7o5bpump", image: "/genesis/honey.png" },
    ]);
    expect(genesisFeeCoins(c).map((t) => t.symbol)).toEqual(["BEE", "HONEY"]);
    expect(unseenLaunched(launchedCoins(c), ["3YsyhXbTPZV9nZcftdYHfRisGQBohc2vXbJQu4uwpump"]).map((t) => t.symbol)).toEqual(["HONEY"]);
    expect(hiveMintAddress(undefined)).toBe(HIVE_MINT_FALLBACK);
    expect(hiveMintAddress("ConfiguredMint111111111111111111111111111")).toBe("ConfiguredMint111111111111111111111111111");
  });
  it("ships real metadata and images under 2 MB for both coins", () => {
    for (const n of ["bee", "honey"]) {
      const m = JSON.parse(readFileSync(new URL(`../apps/web/public/genesis/${n}.json`, import.meta.url), "utf8"));
      expect(m.image).toBe(`https://hivelaunch.fun/genesis/${n}.png`);
      expect(m.website).toBe("https://hivelaunch.fun");
      expect(m.twitter).toBe("https://x.com/JustPixelz");
      expect(m.description).toMatch(/genesis coins of the Hive launchpad/);
      expect(statSync(new URL(`../apps/web/public/genesis/${n}.png`, import.meta.url)).size).toBeLessThan(2_000_000);
    }
  });
  it("names Pip's mainnet wallet as $HIVE creator and as launch wallet, with no $HIVE mint yet and nothing for devnet", () => {
    const c = parseGenesisConfig(shipped);
    expect(c.hive.creator["mainnet-beta"]).toBe("73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw");
    expect(c.launchWallet["mainnet-beta"]).toBe("73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw");
    expect(c.hive.mint).toBeUndefined();
    expect(c.hive.creator.devnet).toBeUndefined();
    expect(c.launchWallet.devnet).toBeUndefined();
  });
  it("does not launch $HIVE: there is no hive create section any more", () => {
    expect(() => parseGenesisConfig({ hive: { name: "Hive", symbol: "HIVE" }, pairedTokens: [] })).not.toThrow(); // unknown keys are ignored, not acted on
    expect(Object.keys(parseGenesisConfig({ pairedTokens: [] }).hive).sort()).toEqual(["creator"]);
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
    ["reuses the HIVE ticker", { pairedTokens: [{ name: "A", symbol: "hive", uri: "/a" }] }],
    ["both devBuySol and devBuyHive", { pairedTokens: [{ name: "A", symbol: "A", uri: "/a", devBuySol: "0.5", devBuyHive: "10" }] }],
    ["bad wallet address", { launchWallet: { "mainnet-beta": "not-an-address" }, pairedTokens: [] }],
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

vi.mock("../apps/web/lib/hive-mint", async (orig) => {
  const actual = await orig<typeof import("../apps/web/lib/hive-mint")>();
  return { ...actual, checkHiveMint: vi.fn(), hiveFeeStatus: vi.fn() };
});

describe("genesis preflight and run (existing $HIVE)", () => {
  const hive = Keypair.generate().publicKey;
  const creator = Keypair.generate();
  const vault = Keypair.generate().publicKey;
  const cfg = parseGenesisConfig(shipped);
  const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const landed = (n: number) => ({ signature: `sig${n}`, lastValidBlockHeight: 10 });
  const state = (): GenesisState => {
    const coins: GenesisState["coins"] = {};
    cfg.pairedTokens.forEach((t, i) => {
      const kp = Keypair.generate();
      coins[`paired:${t.symbol}`] = { role: "paired", name: t.name, symbol: t.symbol, uri: t.uri, mint: kp.publicKey.toBase58(), create: landed(i * 2), feeShare: landed(i * 2 + 1), devBuy: landed(i * 2 + 5) };
    });
    return { version: 1, genesisHash: "G", creator: creator.publicKey.toBase58(), hiveMint: hive.toBase58(), coins };
  };
  const okInfo = { mint: hive.toBase58(), stage: "curve" as const, curveCreator: "C", tokenProgram: TOKEN22 };
  const okFee = { state: "match" as const, vault: vault.toBase58(), curveCreator: "X", admin: "A", adminRevoked: false, shareholders: [], adminIsExpectedCreator: null, detail: "OK" };
  const chain = (st: GenesisState, hiveBalance = "0", solBalance = 10e9) => {
    const send = vi.fn();
    const connection: any = {
      getGenesisHash: async () => "G",
      getAccountInfo: async (k: PublicKey) => (feeSharingConfigPda(new PublicKey(Object.values(st.coins).find((c) => feeSharingConfigPda(new PublicKey(c.mint)).equals(k))?.mint ?? PublicKey.default)).equals(k) && Object.values(st.coins).some((c) => feeSharingConfigPda(new PublicKey(c.mint)).equals(k)) ? { owner: PublicKey.default, data: Buffer.from("cfg"), lamports: 1, executable: false } : null),
      getTokenAccountBalance: async () => ({ value: { amount: hiveBalance } }),
      getBalance: async () => solBalance,
      getSignatureStatuses: async (sigs: string[]) => ({ value: sigs.map(() => ({ err: null, confirmationStatus: "confirmed" })) }),
      sendRawTransaction: send,
    };
    vi.spyOn(PUMP_SDK, "decodeSharingConfig").mockImplementation((() => ({ shareholders: [{ address: creator.publicKey, shareBps: 8000 }, { address: vault, shareBps: 2000 }] })) as never);
    vi.mocked(checkHiveMint).mockResolvedValue(okInfo);
    vi.mocked(hiveFeeStatus).mockResolvedValue(okFee);
    return { connection, send };
  };
  const opts = (connection: any, st: GenesisState, extra: object = {}) => {
    let saved = st;
    return { connection, expectedGenesisHash: "G", signer: { publicKey: creator.publicKey, signAll: async (t: any) => t }, config: cfg, feeWallet: vault, hiveMint: hive, store: { load: () => saved, save: (x: GenesisState) => (saved = x) }, ...extra };
  };
  const pre = (connection: any, st: GenesisState | null, extra: object = {}) => genesisPreflight({ connection, expectedGenesisHash: "G", config: cfg, feeWallet: vault, hiveMint: hive, creator: creator.publicKey, state: st, ...extra });

  it("a finished run sends nothing and reports both coins as existing", async () => {
    const st = state();
    const { connection, send } = chain(st);
    const rows = await runGenesis(opts(connection, st));
    expect(send).not.toHaveBeenCalled();
    expect(rows.map((r) => [r.symbol, r.status])).toEqual([["BEE", "existed"], ["HONEY", "existed"]]);
  });

  it("preflight passes when $HIVE is a live coin, fees go to the vault and nothing is needed", async () => {
    const st = state();
    const { connection } = chain(st);
    const r = await pre(connection, st);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("stops before signing when the RPC is another cluster", async () => {
    const st = state();
    const { connection, send } = chain(st);
    await expect(runGenesis(opts(connection, st, { expectedGenesisHash: "OTHER" }))).rejects.toThrow(/different cluster/);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses placeholder metadata on mainnet", async () => {
    const st = state();
    const { connection } = chain(st);
    connection.getGenesisHash = async () => GENESIS_HASHES["mainnet-beta"];
    const r = await pre(connection, st, { expectedGenesisHash: GENESIS_HASHES["mainnet-beta"], config: { ...cfg, pairedTokens: cfg.pairedTokens.map((t) => ({ ...t, placeholderMetadata: true })) } });
    expect(r.problems.join(" ")).toMatch(/Placeholder metadata/);
  });

  it("on mainnet only the configured launch wallet may run", async () => {
    const st = state();
    const { connection } = chain(st);
    connection.getGenesisHash = async () => GENESIS_HASHES["mainnet-beta"];
    const r = await pre(connection, st, { expectedGenesisHash: GENESIS_HASHES["mainnet-beta"] });
    expect(r.problems.join(" ")).toMatch(/launch wallet is 73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw/);
  });

  it("reports why $HIVE is unusable (not a Pump coin, mayhem, cashback...) and stops", async () => {
    const st = state();
    const { connection, send } = chain(st);
    vi.mocked(checkHiveMint).mockRejectedValue(new HiveMintError("$HIVE is in Mayhem Mode."));
    await expect(runGenesis(opts(connection, st))).rejects.toThrow(/Mayhem Mode/);
    expect(send).not.toHaveBeenCalled();
  });

  it("stops when $HIVE's fees do not go 100% to the fee wallet", async () => {
    const st = state();
    const { connection, send } = chain(st);
    vi.mocked(hiveFeeStatus).mockResolvedValue({ ...okFee, state: "absent", detail: "No fee-sharing config" });
    await expect(runGenesis(opts(connection, st))).rejects.toThrow(/do not go 100% to the fee wallet/);
    expect(send).not.toHaveBeenCalled();
  });

  it("flags a fee sharing controlled by someone other than the expected creator", async () => {
    const st = state();
    const { connection } = chain(st);
    vi.mocked(hiveFeeStatus).mockResolvedValue({ ...okFee, adminIsExpectedCreator: false, admin: "Someone" });
    const r = await pre(connection, st, { config: { ...cfg, hive: { ...cfg.hive, creator: { devnet: "73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw" } } } });
    expect(r.problems.join(" ")).toMatch(/not the expected creator wallet/);
  });

  it("funding preflight: a $HIVE shortfall stops before the first create", async () => {
    const st = state();
    delete st.coins["paired:BEE"].devBuy;
    const c2 = { ...cfg, pairedTokens: cfg.pairedTokens.map((t) => ({ ...t, devBuyHive: "100", devBuySol: "0" })) };
    const { connection, send } = chain(st, "5000000");
    const r = await pre(connection, st, { config: c2 });
    expect(r.ok).toBe(false);
    expect(r.needHive).toBe(105_000_000n); // HONEY's dev buy is already recorded in this state
    expect(r.problems.join(" ")).toMatch(/devBuyHive buys need 105000000 .* holds 5000000/);
    await expect(runGenesis(opts(connection, st, { config: c2 }))).rejects.toThrow(/Preflight failed/);
    expect(send).not.toHaveBeenCalled();
  });

  it("sets $HIVE's fee sharing in the run when the connected wallet is $HIVE's creator (curve stage)", async () => {
    const st = state();
    const { connection } = chain(st);
    vi.mocked(hiveFeeStatus).mockResolvedValue({ ...okFee, state: "absent", curveCreator: creator.publicKey.toBase58(), admin: null, detail: "No fee-sharing config" });
    const r = await pre(connection, st);
    expect(r.problems).toEqual([]);
    expect(r.hiveFeeShareNeeded).toBe(true);
    vi.mocked(checkHiveMint).mockResolvedValue({ ...okInfo, stage: "graduated" });
    expect((await pre(connection, st)).problems.join(" ")).toMatch(/graduated/);
  });

  it("on mainnet only the expected $HIVE creator may set $HIVE's fee sharing", async () => {
    const st = state();
    const { connection } = chain(st);
    vi.mocked(hiveFeeStatus).mockResolvedValue({ ...okFee, state: "absent", curveCreator: creator.publicKey.toBase58(), admin: null, detail: "No fee-sharing config" });
    connection.getGenesisHash = async () => GENESIS_HASHES.devnet;
    const r = await pre(connection, st, { expectedGenesisHash: GENESIS_HASHES.devnet, config: { ...cfg, hive: { ...cfg.hive, creator: { devnet: "73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw" } } } });
    expect(r.problems.join(" ")).toMatch(/only the \$HIVE creator 73koKS/);
  });

  it("SOL preflight: 2 x 0.5 SOL dev buys plus rent and fees", async () => {
    const st = state();
    for (const c of Object.values(st.coins)) delete c.devBuy;
    const c2 = { ...cfg, pairedTokens: cfg.pairedTokens.map((t) => ({ ...t, devBuySol: "0.5" })) };
    const { connection } = chain(st, "0", 0.5e9);
    const r = await pre(connection, st, { config: c2 });
    expect(r.needSol).toBe(1_000_000_000n); // both coins already created in this state: no rent left to pay
    expect(r.problems.join(" ")).toMatch(/needs about 1 SOL/);
    const fresh = await pre(connection, null, { config: c2 });
    expect(fresh.needSol).toBe(1_000_000_000n + 2n * SOL_PER_COIN);
  });

  it("an already recorded dev buy needs no $HIVE", async () => {
    const st = state();
    const c2 = { ...cfg, pairedTokens: cfg.pairedTokens.map((t) => ({ ...t, devBuyHive: "100", devBuySol: "0" })) };
    for (const c of Object.values(st.coins)) c.devBuy = landed(9);
    const { connection } = chain(st, "0");
    expect((await pre(connection, st, { config: c2 })).needHive).toBe(0n);
  });

  it("stops when a paired coin's fee split differs from the config (99/1 is not 80/20)", async () => {
    const st = state();
    const { connection } = chain(st);
    vi.spyOn(PUMP_SDK, "decodeSharingConfig").mockImplementation((() => ({ shareholders: [{ address: creator.publicKey, shareBps: 9900 }, { address: vault, shareBps: 100 }] })) as never);
    await expect(runGenesis(opts(connection, st))).rejects.toThrow(/differs from the config/);
  });

  it("stops when the config changed since a coin was planned", async () => {
    const st = state();
    const { connection } = chain(st);
    st.coins["paired:BEE"].name = "Old name";
    await expect(runGenesis(opts(connection, st))).rejects.toThrow(/config changed/);
  });

  it("refuses state saved for another wallet, cluster or $HIVE", async () => {
    const st = state();
    const { connection } = chain(st);
    st.creator = Keypair.generate().publicKey.toBase58();
    await expect(runGenesis(opts(connection, st))).rejects.toThrow(/another cluster or wallet/);
    const st2 = state();
    st2.hiveMint = Keypair.generate().publicKey.toBase58();
    await expect(runGenesis(opts(connection, st2))).rejects.toThrow(/Saved state is for \$HIVE/);
  });
});

describe("base58", () => {
  it("matches web3.js for public keys, including leading zero bytes", () => {
    for (const k of [Keypair.generate().publicKey, PublicKey.default, new PublicKey(new Uint8Array(32).fill(0).map((_, i) => (i < 3 ? 0 : i)))]) {
      expect(base58(k.toBytes())).toBe(k.toBase58());
    }
  });
});
