import { describe, expect, it } from "vitest";
import { allocate, DEFAULT_ALLOCATION } from "@hive/shared";
import { DEFAULT_RANKING_CONFIG, type RankingConfig, type RankingResult, type Snapshot } from "@hive/ranking";
import { runStep, tick, withFailover, type ChainClient, type CycleView, type OnSigned, type Deps, type Execution, type Store, type TxStatus, type VaultView } from "@hive/keeper";

const HIVE = "Hive111111111111111111111111111111111111111";
const rankingCfg: RankingConfig = { ...DEFAULT_RANKING_CONFIG, minRealBuyers: 2, minBuyerNetQuote: 1n, minAgeSlots: 0 };

function snapshot(mints: string[]): Snapshot {
  return {
    version: 1,
    strategy: "buyers-volume-v1",
    hiveMint: HIVE,
    takenAtSlot: 1000,
    windowStartSlot: 0,
    tokens: mints.map((mint, k) => ({
      mint,
      quoteMint: HIVE,
      depth: 1,
      mayhem: false,
      creator: "c",
      createdAtSlot: 1,
      lastIndexedSlot: 1000,
      flows: Array.from({ length: 3 + k }, (_, i) => ({ wallet: `w${i}`, bought: "1000", sold: "0" })),
    })),
  };
}

class MemStore implements Store {
  exec = new Map<string, Execution>();
  snaps = new Map<number, { canonicalJson: string; result: RankingResult }>();
  states: string[] = [];
  async getExecution(c: number, s: string) {
    return this.exec.get(`${c}:${s}`) ?? null;
  }
  async putExecution(e: Execution) {
    this.exec.set(`${e.cycleId}:${e.step}`, { ...e });
  }
  async saveSnapshot(c: number, canonicalJson: string, result: RankingResult) {
    this.snaps.set(c, { canonicalJson, result });
  }
  async getSnapshot(c: number) {
    return this.snaps.get(c) ?? null;
  }
  async setCycleState(_c: number, state: string) {
    this.states.push(state);
  }
}

/** A small model of the vault program, enough to prove the keeper never double-spends. */
class FakeChain implements ChainClient {
  time = 100_000;
  sigs = new Map<string, TxStatus>();
  sent: string[] = [];
  vaultState: VaultView = { paused: false, openCycleId: null, nextCycleId: 0, lastCycleTs: 0, availableLamports: 6_000n, hiveBalance: 0n };
  cycles = new Map<number, CycleView>();
  failNext = new Map<string, number>();
  /** When set, the named call lands on chain but the process "crashes" before it can record it. */
  crashAfter: string | null = null;
  unbuyable = new Set<number>();
  private n = 0;

  private async tx(name: string, onSigned: OnSigned, apply: () => void): Promise<string> {
    const left = this.failNext.get(name) ?? 0;
    if (left > 0) {
      this.failNext.set(name, left - 1);
      throw new Error(`rpc error on ${name}`);
    }
    const sig = `sig-${name}-${this.n++}`;
    await onSigned(sig);
    try {
      apply();
    } catch (err) {
      this.sigs.set(sig, "failed");
      throw err;
    }
    this.sigs.set(sig, "confirmed");
    this.sent.push(name);
    if (this.crashAfter === name) {
      this.crashAfter = null;
      throw new Crash(sig);
    }
    return sig;
  }
  now() {
    return this.time;
  }
  async currentSlot() {
    return 1000;
  }
  async vault() {
    return { ...this.vaultState };
  }
  async cycle(id: number) {
    const c = this.cycles.get(id);
    return c ? structuredClone(c) : null;
  }
  async status(sig: string) {
    return this.sigs.get(sig) ?? "unknown";
  }
  async collectFees(s: OnSigned) {
    return this.tx("collect", s, () => {});
  }
  async commitTargets(_hash: string, targets: string[], s: OnSigned) {
    return this.tx("commit", s, () => {
      if (this.vaultState.openCycleId !== null) throw new Error("CycleOpen");
      const id = this.vaultState.nextCycleId;
      const budget = this.vaultState.availableLamports;
      const split = allocate(budget, targets.length); // same rule as the vault program's split()
      this.cycles.set(id, {
        id,
        targets,
        mainSolBudget: split.hive,
        slotSolBudget: split.targets[0] ?? 0n,
        solSpentMain: 0n,
        solSpentTarget: [0n, 0n, 0n],
        hiveToBurn: 0n,
        hiveForTarget: [0n, 0n, 0n],
        childBought: [0n, 0n, 0n],
        childBurned: [0n, 0n, 0n],
        finalized: false,
      });
      this.vaultState.openCycleId = id;
      this.vaultState.nextCycleId = id + 1;
    });
  }
  /** $HIVE has graduated to PumpSwap: every $HIVE buy fails. */
  hiveUnbuyable = false;
  async buyHive(id: number, leg: number | "main", max: bigint, s: OnSigned) {
    if (this.hiveUnbuyable) throw new Error("has migrated to PumpSwap");
    return this.tx(`buyHive:${leg}`, s, () => {
      const c = this.cycles.get(id)!;
      if (leg === "main") {
        if (c.solSpentMain + max > c.mainSolBudget) throw new Error("OverBudget");
        c.solSpentMain += max;
        c.hiveToBurn += max * 10n;
      } else {
        if (c.solSpentTarget[leg] + max > c.slotSolBudget) throw new Error("OverBudget");
        c.solSpentTarget[leg] += max;
        c.hiveForTarget[leg] += max * 10n;
      }
      this.vaultState.availableLamports -= max;
    });
  }
  /** Like a real curve buy: spends only part of the earmark, leaving the rest earmarked. */
  partialTargetBuys = false;
  async buyTarget(id: number, i: number, maxHive: bigint, s: OnSigned) {
    return this.tx(`buyTarget:${i}`, s, () => {
      if (this.unbuyable.has(i)) throw new Error("pool unavailable");
      const c = this.cycles.get(id)!;
      if (maxHive > c.hiveForTarget[i]) throw new Error("OverBudget");
      const spent = this.partialTargetBuys ? (maxHive * 95n) / 100n : maxHive;
      c.hiveForTarget[i] -= spent;
      c.childBought[i] += spent * 2n;
    });
  }
  async reassignToBurn(id: number, i: number, s: OnSigned) {
    return this.tx(`reassign:${i}`, s, () => {
      const c = this.cycles.get(id)!;
      c.hiveToBurn += c.hiveForTarget[i];
      c.hiveForTarget[i] = 0n;
    });
  }
  async burnHive(id: number, s: OnSigned) {
    return this.tx("burnHive", s, () => {
      const c = this.cycles.get(id)!;
      if (c.hiveToBurn === 0n) throw new Error("NothingToBurn");
      c.hiveToBurn = 0n;
    });
  }
  async burnTarget(id: number, i: number, s: OnSigned) {
    return this.tx(`burnTarget:${i}`, s, () => {
      const c = this.cycles.get(id)!;
      c.childBurned[i] = c.childBought[i];
    });
  }
  async finalize(id: number, s: OnSigned) {
    return this.tx("finalize", s, () => {
      const c = this.cycles.get(id)!;
      if (c.hiveToBurn > 0n || c.hiveForTarget.some((x) => x > 0n) || c.childBought.some((b, i) => b > c.childBurned[i])) {
        throw new Error("UnburnedTokens");
      }
      c.finalized = true;
      this.vaultState.openCycleId = null;
      this.vaultState.lastCycleTs = this.time;
    });
  }
}
class Crash extends Error {
  constructor(public sig: string) {
    super("process crashed");
  }
}

function deps(chain: FakeChain, store: MemStore, over: Partial<Deps["config"]> = {}): Deps {
  return {
    chain,
    store,
    config: {
      dryRun: false,
      minVaultLamports: 1_000n,
      minIntervalSeconds: 3600,
      maxSpendLamports: 10n ** 12n,
      allocation: DEFAULT_ALLOCATION,
      ranking: rankingCfg,
      maxAttempts: 3,
      backoffMs: () => 0,
      ...over,
    },
    buildSnapshot: async () => snapshot(["A", "B", "C", "D"]),
    log: () => {},
    sleep: async () => {},
    fatal: (err) => err instanceof Crash,
  };
}
const count = (chain: FakeChain, name: string) => chain.sent.filter((s) => s === name).length;

describe("keeper cycle", () => {
  it("runs a full cycle: commit, buy, burn, finalize", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    const out = await tick(deps(chain, store));
    expect(out).toEqual({ kind: "completed", cycleId: 0, targets: ["D", "C", "B"] });
    const c = chain.cycles.get(0)!;
    expect(c.finalized).toBe(true);
    expect(c.solSpentMain).toBe(3_000n);
    expect(c.solSpentTarget).toEqual([1_000n, 1_000n, 1_000n]);
    expect(c.childBurned).toEqual(c.childBought);
    expect(store.states.at(-1)).toBe("accumulating");
    expect(store.snaps.get(0)!.result.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("with only two qualifying coins each gets 25% and $HIVE 50%: nothing is left unspent", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    const out = await tick({ ...deps(chain, store), buildSnapshot: async () => snapshot(["A", "B"]) });
    expect(out).toEqual({ kind: "completed", cycleId: 0, targets: ["B", "A"] });
    const c = chain.cycles.get(0)!;
    expect(c.solSpentMain).toBe(3_000n);
    expect(c.solSpentTarget).toEqual([1_500n, 1_500n, 0n]);
  });

  it("with one qualifying coin it gets the whole ecosystem half", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    const out = await tick({ ...deps(chain, store), buildSnapshot: async () => snapshot(["A"]) });
    expect(out).toEqual({ kind: "completed", cycleId: 0, targets: ["A"] });
    expect(chain.cycles.get(0)!.solSpentTarget).toEqual([3_000n, 0n, 0n]);
  });

  it("waits when the vault is under the minimum or the interval has not passed", async () => {
    const chain = new FakeChain();
    chain.vaultState.availableLamports = 10n;
    expect((await tick(deps(chain, new MemStore()))).kind).toBe("waiting");
    const chain2 = new FakeChain();
    chain2.vaultState.lastCycleTs = chain2.time - 10;
    expect((await tick(deps(chain2, new MemStore()))).kind).toBe("waiting");
    expect(chain2.sent).not.toContain("commit");
  });

  it("does nothing on chain when paused or in dry-run", async () => {
    const paused = new FakeChain();
    paused.vaultState.paused = true;
    expect(await tick(deps(paused, new MemStore()))).toEqual({ kind: "paused" });
    expect(paused.sent).toEqual([]);
    const dry = new FakeChain();
    const out = await tick(deps(dry, new MemStore(), { dryRun: true }));
    expect(out.kind).toBe("dry_run");
    expect(dry.sent).toEqual([]);
  });

  it("retries transient RPC failures with a bounded number of attempts", async () => {
    const chain = new FakeChain();
    chain.failNext.set("buyHive:main", 2);
    await tick(deps(chain, new MemStore()));
    expect(count(chain, "buyHive:main")).toBe(1);

    const chain2 = new FakeChain();
    chain2.failNext.set("commit", 99);
    await expect(tick(deps(chain2, new MemStore()))).rejects.toThrow(/commit/);
  });

  it("recovers after a crash at every step without sending anything twice", async () => {
    const steps = ["commit", "buyHive:main", "buyHive:0", "buyHive:2", "buyTarget:1", "burnHive", "burnTarget:0", "finalize"];
    for (const step of steps) {
      const chain = new FakeChain();
      const store = new MemStore();
      chain.crashAfter = step;
      // The crash happens after the transaction landed but before the keeper stored its signature.
      await tick(deps(chain, store)).catch(() => {});
      const out = await tick(deps(chain, store)); // restart
      expect(out.kind, step).toBe("completed");
      const c = chain.cycles.get(0)!;
      expect(c.finalized, step).toBe(true);
      expect(c.solSpentMain, step).toBe(3_000n);
      expect(c.solSpentTarget, step).toEqual([1_000n, 1_000n, 1_000n]);
      expect(count(chain, "commit"), step).toBe(1);
      expect(count(chain, "finalize"), step).toBe(1);
    }
  });

  it("burns a target's HIVE instead when the target cannot be bought", async () => {
    const chain = new FakeChain();
    chain.unbuyable.add(1);
    const out = await tick(deps(chain, new MemStore()));
    expect(out.kind).toBe("completed");
    const c = chain.cycles.get(0)!;
    expect(c.childBought[1]).toBe(0n);
    expect(c.hiveForTarget).toEqual([0n, 0n, 0n]);
    expect(chain.sent).toContain("reassign:1");
  });

  it("burns $HIVE left earmarked after a partial target buy, so the cycle can finalize", async () => {
    const chain = new FakeChain();
    chain.partialTargetBuys = true;
    const out = await tick(deps(chain, new MemStore()));
    expect(out.kind).toBe("completed");
    const c = chain.cycles.get(0)!;
    expect(c.finalized).toBe(true);
    expect(c.hiveForTarget).toEqual([0n, 0n, 0n]);
    expect(chain.sent.filter((x) => x.startsWith("reassign:")).length).toBe(3);
  });

  it("still finalizes when $HIVE cannot be bought, leaving the SOL in the vault", async () => {
    const chain = new FakeChain();
    chain.hiveUnbuyable = true;
    const out = await tick(deps(chain, new MemStore()));
    expect(out.kind).toBe("completed");
    const c = chain.cycles.get(0)!;
    expect(c.finalized).toBe(true);
    expect(c.solSpentMain).toBe(0n);
    expect(chain.vaultState.availableLamports).toBe(6_000n);
  });

  it("does not open a cycle while $HIVE cannot be bought", async () => {
    const chain = new FakeChain();
    (chain as unknown as { canBuyHive: () => Promise<boolean> }).canBuyHive = async () => false;
    const out = await tick(deps(chain, new MemStore()));
    expect(out.kind).toBe("waiting");
    expect(chain.sent).not.toContain("commit");
  });

  it("skips targets whose market cannot be bought before persisting the selection", async () => {
    const chain = new FakeChain();
    (chain as unknown as { canBuyTarget: (m: string) => Promise<boolean> }).canBuyTarget = async (m) => m !== "C";
    const store = new MemStore();
    const out = await tick(deps(chain, store));
    expect(out).toEqual({ kind: "completed", cycleId: 0, targets: ["D", "B"] });
    expect(store.snaps.get(0)!.result.targets).toEqual(["D", "B"]);
  });

  it("reuses the stored snapshot so a restart commits the same ranking", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    chain.failNext.set("commit", 99);
    await tick(deps(chain, store)).catch(() => {});
    const first = store.snaps.get(0)!.result.snapshotHash;
    chain.failNext.clear();
    store.exec.clear();
    const d = deps(chain, store);
    d.buildSnapshot = async () => snapshot(["X", "Y", "Z"]);
    const out = await tick(d);
    expect(out).toMatchObject({ kind: "completed", targets: ["D", "C", "B"] });
    expect(store.snaps.get(0)!.result.snapshotHash).toBe(first);
  });
});

describe("abandoned cycles and reference prices", () => {
  it("records an abandoned cycle as abandoned, not completed, and then opens the next one", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    chain.failNext.set("finalize", 99);
    await tick(deps(chain, store)).catch(() => {});
    // The admin abandons the stuck cycle after its timeout.
    const c = chain.cycles.get(0)!;
    c.finalized = true;
    c.outcome = "abandoned";
    chain.vaultState.openCycleId = null;
    chain.vaultState.lastCycleTs = chain.time - 7200;
    chain.vaultState.availableLamports = 6_000n; // fees kept accruing
    chain.failNext.clear();
    const out = await tick(deps(chain, store));
    expect(out).toEqual({ kind: "abandoned", cycleId: 0 });
    expect((await store.getExecution(0, "finalize"))!.status).toBe("failed");
    expect(store.states.at(-1)).toBe("failed");
    expect(count(chain, "finalize")).toBe(0);
    const next = await tick(deps(chain, store));
    expect(next, JSON.stringify(next)).toMatchObject({ kind: "completed", cycleId: 1 });
  });

  it("still recovers a finalized (settled) cycle as completed", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    chain.crashAfter = "finalize";
    await tick(deps(chain, store)).catch(() => {});
    chain.cycles.get(0)!.outcome = "settled";
    expect(await tick(deps(chain, store))).toMatchObject({ kind: "completed", cycleId: 0 });
  });

  it("samples prices every pass and waits for $HIVE samples before opening a cycle", async () => {
    const chain = new FakeChain();
    const sampled: string[][] = [];
    let ready = false;
    Object.assign(chain, {
      recordPrices: async (m: string[]) => (sampled.push(m), m),
      missingSamples: async (m: string[]) => (ready ? [] : m),
    });
    const d = { ...deps(chain, new MemStore()), hiveMint: HIVE };
    expect(await tick(d)).toMatchObject({ kind: "waiting", reason: expect.stringMatching(/price samples/) });
    expect(sampled[0][0]).toBe(HIVE);
    expect(sampled[0].slice(1).sort()).toEqual(["B", "C", "D"]);
    expect(chain.sent).not.toContain("commit");
    ready = true;
    expect(await tick(d)).toMatchObject({ kind: "completed" });
  });

  it("discards a rejected selection so the next pass re-ranks instead of wedging", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    let discarded = 0;
    Object.assign(store, { discardSelection: async (c: number) => (discarded++, store.snaps.delete(c), store.exec.delete(`${c}:commit`)) });
    chain.failNext.set("commit", 99);
    const out = await tick(deps(chain, store));
    expect(out).toMatchObject({ kind: "waiting", reason: expect.stringMatching(/re-ranked/) });
    expect(discarded).toBe(1);
    chain.failNext.clear();
    const d = deps(chain, store);
    d.buildSnapshot = async () => snapshot(["X", "Y", "Z"]);
    expect(await tick(d)).toMatchObject({ kind: "completed", cycleId: 0, targets: ["Z", "Y", "X"] });
  });

  it("drops targets without enough fresh samples instead of failing the commit", async () => {
    const chain = new FakeChain();
    Object.assign(chain, { recordPrices: async (m: string[]) => m, missingSamples: async (m: string[]) => m.filter((x) => x === "C") });
    const store = new MemStore();
    const out = await tick({ ...deps(chain, store), hiveMint: HIVE });
    expect(out).toEqual({ kind: "completed", cycleId: 0, targets: ["D", "B"] });
  });
});

describe("runStep", () => {
  it("resolves a sent signature before sending again", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    chain.sigs.set("landed", "confirmed");
    await store.putExecution({ cycleId: 1, step: "x", status: "sent", signature: "landed", attempts: 1, error: null });
    let calls = 0;
    await runStep(deps(chain, store), 1, "x", async () => {
      calls++;
      return "new";
    });
    expect(calls).toBe(0);
  });
  it("resends only after the chain reports failure", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    chain.sigs.set("dead", "failed");
    chain.sigs.set("second", "confirmed");
    await store.putExecution({ cycleId: 1, step: "x", status: "sent", signature: "dead", attempts: 1, error: null });
    let calls = 0;
    await runStep(deps(chain, store), 1, "x", async (onSigned) => {
      calls++;
      await onSigned("second");
      return "second";
    });
    expect(calls).toBe(1);
    expect((await store.getExecution(1, "x"))!.status).toBe("confirmed");
  });
});

describe("runStep expiry", () => {
  it("treats a signature the cluster never saw as failed once its blockhash must have expired", async () => {
    const chain = new FakeChain();
    const store = new MemStore();
    chain.sigs.set("fresh", "confirmed");
    await store.putExecution({ cycleId: 1, step: "x", status: "sent", signature: "never-broadcast", attempts: 1, error: null });
    let calls = 0;
    await runStep(deps(chain, store, { backoffMs: () => 60_000 }), 1, "x", async (onSigned) => {
      calls++;
      await onSigned("fresh");
      return "fresh";
    });
    expect(calls).toBe(1);
    expect((await store.getExecution(1, "x"))!.status).toBe("confirmed");
  });
});

describe("rpc failover", () => {
  it("moves to the next URL and reports the last error if all fail", async () => {
    const seen: string[] = [];
    const v = await withFailover(["https://a.example/?api-key=secret", "https://b.example"], async (u) => {
      seen.push(u);
      if (u.includes("a.example")) throw new Error("timeout");
      return 7;
    });
    expect(v).toBe(7);
    expect(seen).toHaveLength(2);
    await expect(withFailover(["https://a.example"], async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    await expect(withFailover([], async () => 1)).rejects.toThrow(/no RPC/);
  });
});
