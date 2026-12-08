import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getStats, getToken, getTreasuryTotals, listActivity, listCycles, listTokens, getSnapshot } from "@hive/database";

/** Runs the real migration and the site's real queries on an in-process Postgres (PGlite). */
const HIVE = "HiveMint1111111111111111111111111111111111";
let db: ReturnType<typeof drizzle>;

beforeAll(async () => {
  db = drizzle(new PGlite());
  const dir = "packages/database/migrations";
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(`${dir}/${f}`, "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await db.execute(sql.raw(stmt));
    }
  }
});

describe("database", () => {
  it("returns honest zeros on an empty database", async () => {
    expect(await getStats(db, HIVE)).toEqual({ pairedTokens: 0, feesCollectedLamports: "0", spentLamports: "0", hiveBurned: "0", ecosystemBurned: "0", cycles: 0 });
    expect(await listTokens(db, HIVE)).toEqual([]);
    expect(await listCycles(db)).toEqual([]);
    expect(await listActivity(db)).toEqual([]);
    expect(await getToken(db, HIVE, "nope")).toBeNull();
    expect(await getSnapshot(db, 0)).toBeNull();
  });

  it("serves tokens, ranking, cycles and activity from indexed rows", async () => {
    const now = new Date().toISOString();
    for (const [mint, verified] of [["A", true], ["B", true], ["unverified", false]] as const) {
      await db.execute(sql`insert into hive.tokens (mint, quote_mint, depth, creator, bonding_curve, token_program, decimals, created_signature, created_slot, created_at, pairing_verified_at)
        values (${mint}, ${HIVE}, 1, 'c', ${"curve" + mint}, 'tp', 6, ${"sig" + mint}, 1, ${now}, ${verified ? now : null})`);
      await db.execute(sql`insert into hive.token_metadata (mint, name, symbol, uri) values (${mint}, ${"Name " + mint}, ${"SYM" + mint}, 'https://x')`);
    }
    await db.execute(sql`insert into hive.markets (mint, virtual_token_reserves, virtual_quote_reserves, real_quote_reserves, bonding_progress_bps, updated_slot) values ('A', 1000, 2000, 10, 1234, 5)`);
    await db.execute(sql`insert into hive.trades (signature, ix_index, mint, wallet, is_buy, token_amount, quote_amount, slot, block_time) values ('t1', 0, 'A', 'w', true, 5, 700, 3, ${now}), ('t2', 0, 'B', 'w', true, 5, 900, 3, ${now})`);
    await db.execute(sql`insert into hive.cycles (id, state, snapshot_hash, budget_lamports, spent_lamports, finalized_at, commit_signature) values (0, 'accumulating', 'abc', 6000, 5000, ${now}, 'commitsig')`);
    await db.execute(sql`insert into hive.eligibility_records (cycle_id, mint, eligible, reason, real_buyers, volume, score, rank, selected) values (0, 'A', true, null, 30, 100, 300, 1, true), (0, 'B', false, 'too_few_real_buyers', 2, 10, 6, null, false)`);
    await db.execute(sql`insert into hive.ranking_snapshots (cycle_id, strategy, hash, canonical_json, config, result) values (0, 'buyers-volume-v1', 'abc', '{"a":1}', '{}', '{}')`);
    await db.execute(sql`insert into hive.treasury_transactions (signature, kind, asset, amount, slot, block_time) values ('fee1', 'fee_collection', 'SOL', 9000, 1, ${now})`);
    await db.execute(sql`insert into hive.buyback_transactions (signature, cycle_id, mint, is_main_token, spent_asset, spent_amount, tokens_bought, venue, slot, block_time) values ('buy1', 0, ${HIVE}, true, 'SOL', 3000, 77, 'pump', 2, ${now}), ('buy2', 0, 'A', false, ${HIVE}, 40, 55, 'pump', 2, ${now})`);
    await db.execute(sql`insert into hive.burn_transactions (signature, cycle_id, mint, is_main_token, amount, slot, block_time) values ('burn1', 0, ${HIVE}, true, 77, 3, ${now}), ('burn2', 0, 'A', false, 55, 3, ${now})`);

    expect(await getStats(db, HIVE)).toEqual({ pairedTokens: 2, feesCollectedLamports: "9000", spentLamports: "3000", hiveBurned: "77", ecosystemBurned: "55", cycles: 1 });

    const byRank = await listTokens(db, HIVE);
    expect(byRank.map((t) => t.mint)).toEqual(["A", "B"]); // unverified pairing is never listed
    expect(byRank[0]).toMatchObject({ rank: 1, eligible: true, volume24h: "700", bondingProgressBps: 1234, symbol: "SYMA" });
    expect((await listTokens(db, HIVE, { sort: "volume" })).map((t) => t.mint)).toEqual(["B", "A"]);
    expect((await listTokens(db, HIVE, { eligibility: "eligible" })).map((t) => t.mint)).toEqual(["A"]);
    expect((await listTokens(db, HIVE, { q: "symb" })).map((t) => t.mint)).toEqual(["B"]);
    expect((await listTokens(db, HIVE, { q: "100%_" }))).toEqual([]); // wildcards in user input are escaped

    const a = await getToken(db, HIVE, "A");
    expect(a!.flywheel).toEqual({ bought: "55", burned: "55", spent: "40", selected: 1 });
    expect(a!.transactions.map((t) => t.kind).sort()).toEqual(["burn", "buyback"]);
    expect(await getToken(db, HIVE, "unverified")).toBeNull();

    const [cycle] = await listCycles(db);
    expect(cycle).toMatchObject({ id: 0, spentLamports: "5000", targets: ["A"], commitSignature: "commitsig" });
    expect((await getSnapshot(db, 0))!.canonicalJson).toBe('{"a":1}');
    expect((await listActivity(db)).length).toBe(5);
    expect((await listActivity(db, { kind: "burn" })).map((r) => r.signature).sort()).toEqual(["burn1", "burn2"]);
    expect((await listActivity(db, { mint: "A" })).length).toBe(2);
    expect(await getTreasuryTotals(db)).toEqual({ fees: "9000", spent: "3000", main: "3000", eco: "0" });
  });

  it("deduplicates by signature", async () => {
    await expect(db.execute(sql`insert into hive.burn_transactions (signature, cycle_id, mint, is_main_token, amount, slot, block_time) values ('burn1', 0, 'A', false, 1, 3, now())`)).rejects.toThrow();
    await expect(db.execute(sql`insert into hive.trades (signature, ix_index, mint, wallet, is_buy, token_amount, quote_amount, slot, block_time) values ('t1', 0, 'A', 'w', true, 5, 700, 3, now())`)).rejects.toThrow();
  });
});
