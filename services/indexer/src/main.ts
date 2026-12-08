import { getTokenMetadata } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import { sql } from "drizzle-orm";
import pino from "pino";
import { loadServerEnv, rpcUrls } from "@hive/config";
import { burns, buybacks, createDb, cycles, indexerCheckpoints, markets, tokenMetadata, tokens, trades, treasuryTransactions } from "@hive/database";
import { bondingProgressBps, CURVE_QUOTE_MINT_OFFSET, decodeCurve, decodeVaultEvents, isHivePaired, priceOf, PUMP_PROGRAM_ID, tradeFromBalances, type TokenBalance } from "./index";

/**
 * Indexer process. The chain is the source of truth: every row is derived from an
 * account or a confirmed transaction, inserts are keyed by signature so replays are
 * harmless, and a per-stream checkpoint lets it resume after downtime.
 * STATUS: not yet run against a cluster. Trades after PumpSwap migration are not indexed yet.
 */
const log = pino({ name: "indexer" });
const PUMP_FEES_PROGRAM = "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ";
const env = loadServerEnv();
const urls = rpcUrls(env);
if (!env.DATABASE_URL || urls.length === 0 || !env.NEXT_PUBLIC_HIVE_MINT) {
  log.warn("Indexer idle: DATABASE_URL, an RPC URL and NEXT_PUBLIC_HIVE_MINT are all required.");
  setInterval(() => {}, 1 << 30);
} else {
  void run(env.DATABASE_URL, urls, env.NEXT_PUBLIC_HIVE_MINT, env.NEXT_PUBLIC_HIVE_PROGRAM_ID);
}

async function run(dbUrl: string, rpc: string[], hiveMint: string, programId?: string) {
  const db = createDb(dbUrl);
  let rpcIndex = 0;
  const conn = () => new Connection(rpc[rpcIndex % rpc.length], "confirmed");

  async function checkpoint(stream: string) {
    const [row] = await db.select().from(indexerCheckpoints).where(sql`${indexerCheckpoints.stream} = ${stream}`);
    return row?.lastSignature ?? undefined;
  }
  async function saveCheckpoint(stream: string, signature: string, slot: number) {
    await db.insert(indexerCheckpoints).values({ stream, lastSignature: signature, lastSlot: slot }).onConflictDoUpdate({ target: indexerCheckpoints.stream, set: { lastSignature: signature, lastSlot: slot, updatedAt: new Date() } });
  }
  /** Signatures newer than the checkpoint, oldest first, paging back as far as needed (backfill). */
  async function newSignatures(address: PublicKey, until?: string) {
    const all: Array<{ signature: string; slot: number; blockTime?: number | null; err: unknown }> = [];
    let before: string | undefined;
    for (;;) {
      const page = await conn().getSignaturesForAddress(address, { until, before, limit: 1000 }, "confirmed");
      all.push(...page);
      if (page.length < 1000) break;
      before = page[page.length - 1].signature;
    }
    return all.reverse();
  }

  /** Finds the mint behind a curve from its oldest transaction and records it. Returns the mint, or null. */
  async function learnToken(curve: PublicKey, creator: string): Promise<string | null> {
    const sigs = await newSignatures(curve);
    const first = sigs.find((s) => !s.err);
    if (!first) return null;
    const tx = await conn().getTransaction(first.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx) return null;
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }).keySegments().flat();
    const mint = keys.find((k) => PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), k.toBuffer()], PUMP_PROGRAM_ID)[0].equals(curve));
    if (!mint) return null;
    const info = await conn().getAccountInfo(mint, "confirmed");
    if (!info) return null;
    const when = new Date((tx.blockTime ?? first.blockTime ?? Math.floor(Date.now() / 1000)) * 1000);
    await db
      .insert(tokens)
      .values({ mint: mint.toBase58(), quoteMint: hiveMint, depth: 1, mayhem: false, creator, bondingCurve: curve.toBase58(), tokenProgram: info.owner.toBase58(), decimals: info.data[44] ?? 6, createdSignature: first.signature, createdSlot: first.slot, createdAt: when, launchedViaHive: false, pairingVerifiedAt: new Date() })
      .onConflictDoNothing();
    // Pump coins are Token-2022 mints carrying their name/symbol/uri in the metadata extension.
    const md = await getTokenMetadata(conn(), mint, "confirmed", info.owner).catch(() => null);
    if (md) {
      await db.insert(tokenMetadata).values({ mint: mint.toBase58(), name: md.name.slice(0, 64), symbol: md.symbol.slice(0, 16), uri: md.uri.slice(0, 300) }).onConflictDoNothing();
    }
    log.info({ mint: mint.toBase58(), curve: curve.toBase58() }, "discovered paired coin");
    return mint.toBase58();
  }

  async function discover() {
    const accounts = await conn().getProgramAccounts(PUMP_PROGRAM_ID, { commitment: "confirmed", filters: [{ memcmp: { offset: CURVE_QUOTE_MINT_OFFSET, bytes: hiveMint } }] });
    const slot = await conn().getSlot("confirmed");
    for (const { pubkey, account } of accounts) {
      const curve = decodeCurve(account.data);
      if (!isHivePaired(curve, hiveMint)) continue;
      let [known] = await db.select({ mint: tokens.mint }).from(tokens).where(sql`${tokens.bondingCurve} = ${pubkey.toBase58()}`);
      if (!known) {
        // Not registered through /api/launch/confirm (tab closed, launched elsewhere): learn the mint from the
        // curve's create transaction so every $HIVE-paired coin can be ranked.
        const learned = await learnToken(pubkey, curve.creator);
        if (!learned) continue;
        known = { mint: learned };
      }
      await db
        .insert(markets)
        .values({ mint: known.mint, venue: curve.complete ? "pumpswap" : "curve", complete: curve.complete, virtualTokenReserves: curve.virtualTokenReserves.toString(), virtualQuoteReserves: curve.virtualQuoteReserves.toString(), realTokenReserves: curve.realTokenReserves.toString(), realQuoteReserves: curve.realQuoteReserves.toString(), bondingProgressBps: bondingProgressBps(curve), updatedSlot: slot })
        .onConflictDoUpdate({ target: markets.mint, set: { venue: curve.complete ? "pumpswap" : "curve", complete: curve.complete, virtualTokenReserves: curve.virtualTokenReserves.toString(), virtualQuoteReserves: curve.virtualQuoteReserves.toString(), realTokenReserves: curve.realTokenReserves.toString(), realQuoteReserves: curve.realQuoteReserves.toString(), bondingProgressBps: bondingProgressBps(curve), updatedSlot: slot, updatedAt: new Date() } });
    }
  }

  async function syncTrades() {
    const list = await db.select({ mint: tokens.mint, curve: tokens.bondingCurve }).from(tokens).where(sql`${tokens.quoteMint} = ${hiveMint}`);
    for (const t of list) {
      const stream = `trades:${t.mint}`;
      for (const s of await newSignatures(new PublicKey(t.curve), await checkpoint(stream))) {
        if (!s.err) {
          const tx = await conn().getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
          const trade = tx?.meta ? tradeFromBalances((tx.meta.preTokenBalances ?? []) as TokenBalance[], (tx.meta.postTokenBalances ?? []) as TokenBalance[], t.mint, hiveMint, t.curve) : null;
          if (trade && tx) {
            const when = new Date((tx.blockTime ?? 0) * 1000);
            const price = priceOf(trade.quoteAmount, trade.tokenAmount).toString();
            const bucket = new Date(Math.floor(when.getTime() / 60_000) * 60_000);
            await db.transaction(async (trx) => {
              const inserted = await trx.insert(trades).values({ signature: s.signature, ixIndex: 0, mint: t.mint, wallet: trade.wallet, isBuy: trade.isBuy, tokenAmount: trade.tokenAmount.toString(), quoteAmount: trade.quoteAmount.toString(), slot: s.slot, blockTime: when }).onConflictDoNothing().returning({ signature: trades.signature });
              if (inserted.length === 0) return; // already indexed: do not count its volume twice
              await trx.execute(sql`insert into hive.price_snapshots (mint, bucket, open, high, low, close, volume_quote)
                values (${t.mint}, ${bucket.toISOString()}, ${price}, ${price}, ${price}, ${price}, ${trade.quoteAmount.toString()})
                on conflict (mint, bucket) do update set high = greatest(hive.price_snapshots.high, excluded.high), low = least(hive.price_snapshots.low, excluded.low),
                  close = excluded.close, volume_quote = hive.price_snapshots.volume_quote + excluded.volume_quote`);
            });
          }
        }
        await saveCheckpoint(stream, s.signature, s.slot);
      }
    }
  }

  async function syncVault(program: string) {
    for (const s of await newSignatures(new PublicKey(program), await checkpoint("vault"))) {
      if (!s.err) {
        const tx = await conn().getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        const when = new Date((tx?.blockTime ?? 0) * 1000);
        const events = decodeVaultEvents(tx?.meta?.logMessages ?? []);
        for (const [i, e] of events.entries()) {
          if (e.type === "CycleCommitted") {
            await db.insert(cycles).values({ id: Number(e.id), state: "buying", snapshotHash: e.snapshotHash, budgetLamports: e.budget.toString(), commitSignature: s.signature, startedAt: when }).onConflictDoUpdate({ target: cycles.id, set: { snapshotHash: e.snapshotHash, budgetLamports: e.budget.toString(), commitSignature: s.signature } });
            await db.insert(treasuryTransactions).values({ signature: s.signature, ixIndex: i, kind: "ranking_commit", asset: "SOL", amount: e.budget.toString(), cycleId: Number(e.id), slot: s.slot, blockTime: when }).onConflictDoNothing();
          } else if (e.type === "BuyExecuted") {
            // Leg 255 is the $HIVE half. Other legs buy $HIVE earmarked for a paired token: that SOL is the paired half.
            const main = e.mint === hiveMint && e.leg === 255;
            await db.insert(buybacks).values({ signature: s.signature, cycleId: Number(e.cycle), mint: e.mint, isMainToken: main, spentAsset: e.mint === hiveMint ? "SOL" : hiveMint, spentAmount: e.spent.toString(), tokensBought: e.received.toString(), venue: "pump", slot: s.slot, blockTime: when }).onConflictDoNothing();
          } else if (e.type === "Burned") {
            await db.insert(burns).values({ signature: s.signature, cycleId: Number(e.cycle), mint: e.mint, isMainToken: e.mint === hiveMint, amount: e.amount.toString(), slot: s.slot, blockTime: when }).onConflictDoNothing();
          } else if (e.type === "CycleFinalized") {
            await db.update(cycles).set({ state: "accumulating", spentLamports: e.solSpent.toString(), finalizedAt: when, finalizeSignature: s.signature }).where(sql`${cycles.id} = ${Number(e.id)}`);
            await db.insert(treasuryTransactions).values({ signature: s.signature, ixIndex: i, kind: "cycle_complete", asset: "SOL", amount: e.solSpent.toString(), cycleId: Number(e.id), slot: s.slot, blockTime: when }).onConflictDoNothing();
          } else if (e.type === "ConfigApplied" || e.type === "PauseSet") {
            await db.insert(treasuryTransactions).values({ signature: s.signature, ixIndex: i, kind: e.type === "PauseSet" ? "pause" : "config_change", asset: "SOL", amount: "0", detail: JSON.parse(JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? v.toString() : v))), slot: s.slot, blockTime: when }).onConflictDoNothing();
          }
        }
      }
      await saveCheckpoint("vault", s.signature, s.slot);
    }
  }

  /** SOL arriving at the vault outside the vault program: Pump creator-fee distributions and plain deposits. */
  async function syncDeposits(program: string, vault: string) {
    const vaultKey = new PublicKey(vault);
    for (const s of await newSignatures(vaultKey, await checkpoint("deposits"))) {
      if (!s.err) {
        const tx = await conn().getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        const keys = tx ? tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }).keySegments().flat().map((k) => k.toBase58()) : [];
        const idx = keys.indexOf(vault);
        if (tx?.meta && idx >= 0 && !keys.includes(program)) {
          const delta = BigInt(tx.meta.postBalances[idx]) - BigInt(tx.meta.preBalances[idx]);
          if (delta > 0n) {
            const isFee = (tx.meta.logMessages ?? []).some((l) => l.includes(PUMP_FEES_PROGRAM) || /creator ?fee/i.test(l));
            await db
              .insert(treasuryTransactions)
              .values({ signature: s.signature, ixIndex: 0, kind: isFee ? "fee_collection" : "treasury_deposit", asset: "SOL", amount: delta.toString(), slot: s.slot, blockTime: new Date((tx.blockTime ?? 0) * 1000) })
              .onConflictDoNothing();
          }
        }
      }
      await saveCheckpoint("deposits", s.signature, s.slot);
    }
  }

  let failures = 0;
  for (;;) {
    try {
      await discover();
      await syncTrades();
      if (programId) await syncVault(programId);
      if (programId && env.NEXT_PUBLIC_TREASURY_PDA) await syncDeposits(programId, env.NEXT_PUBLIC_TREASURY_PDA);
      failures = 0;
      await new Promise((r) => setTimeout(r, 15_000));
    } catch (err) {
      failures += 1;
      rpcIndex += 1; // rotate to the next RPC on any failure
      const wait = Math.min(120_000, 2_000 * 2 ** Math.min(failures, 6));
      log.error({ err: err instanceof Error ? err.message : String(err), failures, wait }, "indexer pass failed, backing off");
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
