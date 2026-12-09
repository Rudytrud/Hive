import { describe, expect, it } from "vitest";
import { allocate, DEFAULT_ALLOCATION, formatUnits, isqrt } from "@hive/shared";
import { DEFAULT_RANKING_CONFIG, rank, snapshotHash, type Snapshot, type SnapshotToken } from "@hive/ranking";

const HIVE = "Hive111111111111111111111111111111111111111";
const cfg = { ...DEFAULT_RANKING_CONFIG, minRealBuyers: 3, minBuyerNetQuote: 100n, perBuyerCapQuote: 10_000n, minAgeSlots: 10 };

function token(mint: string, buyers: Array<[string, number, number]>, over: Partial<SnapshotToken> = {}): SnapshotToken {
  return {
    mint,
    quoteMint: HIVE,
    depth: 1,
    mayhem: false,
    creator: "creator",
    createdAtSlot: 100,
    lastIndexedSlot: 1000,
    flows: buyers.map(([wallet, bought, sold]) => ({ wallet, bought: String(bought), sold: String(sold) })),
    ...over,
  };
}
const snap = (tokens: SnapshotToken[]): Snapshot => ({
  version: 1,
  strategy: "buyers-volume-v1",
  hiveMint: HIVE,
  takenAtSlot: 1000,
  windowStartSlot: 0,
  tokens,
});
const many = (n: number, amount: number): Array<[string, number, number]> =>
  Array.from({ length: n }, (_, i) => [`w${i}`, amount, 0]);

describe("allocation", () => {
  it("splits 50/50 and conserves every lamport", () => {
    for (const total of [0n, 1n, 7n, 1_000_000_007n, 10n ** 18n + 1n]) {
      for (const n of [0, 1, 2, 3]) {
        const a = allocate(total, n);
        expect(a.hive + a.targets.reduce((s, x) => s + x, 0n) + a.carried).toBe(total);
        expect(a.targets).toHaveLength(n);
      }
    }
    const a = allocate(6_000n, 3);
    expect(a).toEqual({ hive: 3_000n, targets: [1_000n, 1_000n, 1_000n], carried: 0n });
  });
  it("splits the ecosystem half evenly among the coins that qualify (Pip's rule), like the vault program", () => {
    expect(allocate(6_000n, 2)).toEqual({ hive: 3_000n, targets: [1_500n, 1_500n], carried: 0n });
    expect(allocate(6_000n, 1)).toEqual({ hive: 3_000n, targets: [3_000n], carried: 0n });
    expect(allocate(6_000n, 0)).toEqual({ hive: 3_000n, targets: [], carried: 3_000n });
    expect(allocate(8n, 3)).toEqual({ hive: 5n, targets: [1n, 1n, 1n], carried: 0n }); // dust to $HIVE
  });
  it("rejects bad input", () => {
    expect(() => allocate(-1n, 0)).toThrow();
    expect(() => allocate(1n, 4)).toThrow();
    expect(() => allocate(1n, 1, { ...DEFAULT_ALLOCATION, hiveBps: 10_001n })).toThrow();
  });
});

describe("integer helpers", () => {
  it("isqrt is exact at boundaries", () => {
    expect(isqrt(0n)).toBe(0n);
    expect(isqrt(15n)).toBe(3n);
    expect(isqrt(16n)).toBe(4n);
    const big = 2n ** 127n - 1n;
    const r = isqrt(big);
    expect(r * r <= big && (r + 1n) * (r + 1n) > big).toBe(true);
  });
  it("formats without floats", () => {
    expect(formatUnits(1_234_567_890_123n, 9)).toBe("1,234.5678");
    expect(formatUnits(1n, 9, 9)).toBe("0.000000001");
    expect(formatUnits(0n, 6)).toBe("0");
  });
});

describe("ranking", () => {
  it("ranks by real buyers times sqrt of capped net volume", () => {
    const r = rank(snap([token("A", many(4, 400)), token("B", many(9, 100)), token("C", many(3, 10_000))]), cfg);
    // A: 4*sqrt(1600)=160, B: 9*sqrt(900)=270, C: 3*sqrt(30000)=3*173=519
    expect(r.targets).toEqual(["C", "B", "A"]);
    expect(r.ranked.find((t) => t.mint === "C")).toMatchObject({ score: "519", rank: 1, realBuyers: 3 });
  });
  it("ignores wash trades, the creator and whale concentration", () => {
    const washed = token("W", [...many(2, 500), ["wash1", 900_000, 900_000], ["wash2", 500_000, 499_950], ["creator", 99_999, 0]]);
    const r = rank(snap([washed]), cfg);
    expect(r.ranked[0]).toMatchObject({ eligible: false, reason: "too_few_real_buyers", realBuyers: 2 });
    const whale = rank(snap([token("X", [...many(2, 100), ["whale", 10 ** 12, 0]])]), cfg);
    expect(whale.ranked[0].volume).toBe("10200");
  });
  it("applies eligibility rules with a reason", () => {
    const r = rank(
      snap([
        token("sol", many(5, 500), { quoteMint: "So11111111111111111111111111111111111111112" }),
        token("deep", many(5, 500), { depth: 2 }),
        token("mayhem", many(5, 500), { mayhem: true }),
        token("new", many(5, 500), { createdAtSlot: 995 }),
        token("blocked", many(5, 500)),
        token("ok", many(5, 500)),
      ]),
      { ...cfg, blocklist: ["blocked"] },
    );
    const reason = (m: string) => r.ranked.find((t) => t.mint === m)!.reason;
    expect([reason("sol"), reason("deep"), reason("mayhem"), reason("new"), reason("blocked"), reason("ok")]).toEqual([
      "not_hive_paired",
      "wrong_depth",
      "mayhem",
      "too_new",
      "blocklisted",
      null,
    ]);
    expect(r.targets).toEqual(["ok"]);
  });
  it("selects at most three and breaks ties by age then mint", () => {
    const r = rank(
      snap([
        token("D", many(4, 400)),
        token("B", many(4, 400)),
        token("C", many(4, 400), { createdAtSlot: 50 }),
        token("A", many(4, 400)),
        token("E", many(8, 400)),
      ]),
      cfg,
    );
    expect(r.targets).toEqual(["E", "C", "A"]);
  });
  it("is reproducible regardless of input order", () => {
    const tokens = [token("A", many(4, 400)), token("B", many(9, 100)), token("C", many(3, 10_000))];
    const shuffled = [tokens[2], tokens[0], { ...tokens[1], flows: [...tokens[1].flows].reverse() }];
    const a = rank(snap(tokens), cfg);
    const b = rank(snap(shuffled), cfg);
    expect(a).toEqual(b);
    expect(a.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshotHash(snap([token("A", many(4, 401))]))).not.toBe(snapshotHash(snap([token("A", many(4, 400))])));
  });
  it("rejects malformed snapshots", () => {
    expect(() => rank(snap([token("A", []), token("A", [])]), cfg)).toThrow(/duplicate mint/);
    expect(() => rank(snap([token("A", [["w", 1, 0], ["w", 1, 0]])]), cfg)).toThrow(/duplicate wallet/);
  });
});
