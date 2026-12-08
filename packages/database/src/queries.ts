import { sql, type SQL } from "drizzle-orm";

/**
 * Read models for the site. Every function takes anything with drizzle's
 * `execute`, so the same SQL runs on postgres-js in production and PGlite in tests.
 * Amounts come back as decimal strings; callers turn them into bigint.
 */
export interface Executor {
  execute(query: SQL): Promise<unknown>;
}

async function rows<T>(db: Executor, query: SQL): Promise<T[]> {
  const res = (await db.execute(query)) as unknown;
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] }).rows ?? []) as T[];
}

export interface Stats {
  pairedTokens: number;
  feesCollectedLamports: string;
  spentLamports: string;
  hiveBurned: string;
  ecosystemBurned: string;
  cycles: number;
}

export async function getStats(db: Executor, hiveMint: string): Promise<Stats> {
  const [r] = await rows<Record<string, string | number>>(
    db,
    sql`select
      (select count(*)::int from hive.tokens where quote_mint = ${hiveMint} and pairing_verified_at is not null) as paired,
      (select coalesce(sum(amount),0)::text from hive.treasury_transactions where kind = 'fee_collection' and asset = 'SOL') as fees,
      (select coalesce(sum(spent_amount),0)::text from hive.buyback_transactions where spent_asset = 'SOL') as spent,
      (select coalesce(sum(amount),0)::text from hive.burn_transactions where is_main_token) as hive_burned,
      (select coalesce(sum(amount),0)::text from hive.burn_transactions where not is_main_token) as eco_burned,
      (select count(*)::int from hive.cycles where finalized_at is not null) as cycles`,
  );
  return {
    pairedTokens: Number(r.paired),
    feesCollectedLamports: String(r.fees),
    spentLamports: String(r.spent),
    hiveBurned: String(r.hive_burned),
    ecosystemBurned: String(r.eco_burned),
    cycles: Number(r.cycles),
  };
}

export interface TokenRow {
  mint: string;
  name: string | null;
  symbol: string | null;
  image: string | null;
  creator: string;
  createdAt: string;
  launchedViaHive: boolean;
  venue: string | null;
  complete: boolean | null;
  bondingProgressBps: number | null;
  virtualTokenReserves: string | null;
  virtualQuoteReserves: string | null;
  realQuoteReserves: string | null;
  volume24h: string;
  /** Close price 24h ago and now, same integer units; null when there is no history. */
  priceNow: string | null;
  price24hAgo: string | null;
  rank: number | null;
  eligible: boolean | null;
  reason: string | null;
  score: string | null;
}

export type TokenSort = "rank" | "volume" | "created" | "marketcap";

export async function listTokens(
  db: Executor,
  hiveMint: string,
  opts: { q?: string; sort?: TokenSort; eligibility?: "all" | "eligible" | "ineligible"; limit?: number } = {},
): Promise<TokenRow[]> {
  const q = opts.q?.trim();
  const like = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const order =
    opts.sort === "volume"
      ? sql`x.volume24h::numeric desc, x."createdAt" desc`
      : opts.sort === "created"
        ? sql`x."createdAt" desc`
        : opts.sort === "marketcap"
          ? sql`x.mc desc nulls last, x."createdAt" desc`
          : sql`x.rank asc nulls last, x.volume24h::numeric desc, x."createdAt" desc`;
  const elig =
    opts.eligibility === "eligible" ? sql`and e.eligible is true` : opts.eligibility === "ineligible" ? sql`and e.eligible is not true` : sql``;
  const search = like ? sql`and (md.name ilike ${like} or md.symbol ilike ${like} or t.mint = ${q})` : sql``;
  return rows<TokenRow>(
    db,
    sql`with last_cycle as (select max(cycle_id) as id from hive.eligibility_records)
    select * from (select t.mint, md.name, md.symbol, md.image, t.creator, t.created_at as "createdAt", t.launched_via_hive as "launchedViaHive",
      (case when m.virtual_token_reserves > 0 then m.virtual_quote_reserves / m.virtual_token_reserves end) as mc,
      m.venue, m.complete, m.bonding_progress_bps as "bondingProgressBps",
      m.virtual_token_reserves::text as "virtualTokenReserves", m.virtual_quote_reserves::text as "virtualQuoteReserves",
      m.real_quote_reserves::text as "realQuoteReserves",
      coalesce((select sum(quote_amount) from hive.trades tr where tr.mint = t.mint and tr.block_time > now() - interval '24 hours'),0)::text as volume24h,
      (select close::text from hive.price_snapshots p where p.mint = t.mint order by bucket desc limit 1) as "priceNow",
      (select close::text from hive.price_snapshots p where p.mint = t.mint and bucket <= now() - interval '24 hours' order by bucket desc limit 1) as "price24hAgo",
      e.rank, e.eligible, e.reason, e.score::text as score
    from hive.tokens t
    left join hive.token_metadata md on md.mint = t.mint
    left join hive.markets m on m.mint = t.mint
    left join hive.eligibility_records e on e.mint = t.mint and e.cycle_id = (select id from last_cycle)
    where t.quote_mint = ${hiveMint} and t.pairing_verified_at is not null ${search} ${elig}) x
    order by ${order}
    limit ${Math.min(opts.limit ?? 200, 500)}`,
  );
}

export async function getToken(db: Executor, hiveMint: string, mint: string) {
  const [token] = await rows<TokenRow & { description: string | null; website: string | null; x: string | null; telegram: string | null; bondingCurve: string; pool: string | null }>(
    db,
    sql`with last_cycle as (select max(cycle_id) as id from hive.eligibility_records)
    select t.mint, md.name, md.symbol, md.image, md.description, md.website, md.x, md.telegram, t.creator, t.bonding_curve as "bondingCurve",
      t.created_at as "createdAt", t.launched_via_hive as "launchedViaHive", m.venue, m.pool, m.complete, m.bonding_progress_bps as "bondingProgressBps",
      m.virtual_token_reserves::text as "virtualTokenReserves", m.virtual_quote_reserves::text as "virtualQuoteReserves", m.real_quote_reserves::text as "realQuoteReserves",
      coalesce((select sum(quote_amount) from hive.trades tr where tr.mint = t.mint and tr.block_time > now() - interval '24 hours'),0)::text as volume24h,
      (select close::text from hive.price_snapshots p where p.mint = t.mint order by bucket desc limit 1) as "priceNow",
      (select close::text from hive.price_snapshots p where p.mint = t.mint and bucket <= now() - interval '24 hours' order by bucket desc limit 1) as "price24hAgo",
      e.rank, e.eligible, e.reason, e.score::text as score
    from hive.tokens t
    left join hive.token_metadata md on md.mint = t.mint
    left join hive.markets m on m.mint = t.mint
    left join hive.eligibility_records e on e.mint = t.mint and e.cycle_id = (select id from last_cycle)
    where t.mint = ${mint} and t.quote_mint = ${hiveMint} and t.pairing_verified_at is not null`,
  );
  if (!token) return null;
  const [flywheel] = await rows<{ bought: string; burned: string; spent: string; selected: number }>(
    db,
    sql`select
      (select coalesce(sum(tokens_bought),0)::text from hive.buyback_transactions where mint = ${mint}) as bought,
      (select coalesce(sum(amount),0)::text from hive.burn_transactions where mint = ${mint}) as burned,
      (select coalesce(sum(spent_amount),0)::text from hive.buyback_transactions where mint = ${mint}) as spent,
      (select count(*)::int from hive.eligibility_records where mint = ${mint} and selected) as selected`,
  );
  const history = await rows<{ cycleId: number; rank: number | null; eligible: boolean; reason: string | null; selected: boolean }>(
    db,
    sql`select cycle_id as "cycleId", rank, eligible, reason, selected from hive.eligibility_records where mint = ${mint} order by cycle_id desc limit 20`,
  );
  const transactions = await rows<{ signature: string; kind: string; amount: string; cycleId: number; blockTime: string }>(
    db,
    sql`select signature, 'buyback' as kind, tokens_bought::text as amount, cycle_id as "cycleId", block_time as "blockTime" from hive.buyback_transactions where mint = ${mint}
        union all
        select signature, 'burn' as kind, amount::text, cycle_id, block_time from hive.burn_transactions where mint = ${mint}
        order by "blockTime" desc limit 100`,
  );
  const candles = await rows<{ t: string; open: string; high: string; low: string; close: string }>(
    db,
    sql`select bucket as t, open::text, high::text, low::text, close::text from hive.price_snapshots where mint = ${mint} order by bucket asc limit 5000`,
  );
  return { token, flywheel, history, transactions, candles };
}

export interface CycleRow {
  id: number;
  state: string;
  snapshotHash: string | null;
  budgetLamports: string | null;
  spentLamports: string;
  startedAt: string;
  finalizedAt: string | null;
  commitSignature: string | null;
  finalizeSignature: string | null;
  failure: string | null;
  targets: string[] | null;
}

export async function listCycles(db: Executor, limit = 25): Promise<CycleRow[]> {
  return rows<CycleRow>(
    db,
    sql`select c.id, c.state, c.snapshot_hash as "snapshotHash", c.budget_lamports::text as "budgetLamports", c.spent_lamports::text as "spentLamports",
      c.started_at as "startedAt", c.finalized_at as "finalizedAt", c.commit_signature as "commitSignature", c.finalize_signature as "finalizeSignature", c.failure,
      (select array_agg(mint order by rank) from hive.eligibility_records e where e.cycle_id = c.id and e.selected) as targets
    from hive.cycles c order by c.id desc limit ${limit}`,
  );
}

export async function getSnapshot(db: Executor, cycleId: number) {
  const [r] = await rows<{ hash: string; strategy: string; canonicalJson: string; config: unknown; result: unknown }>(
    db,
    sql`select hash, strategy, canonical_json as "canonicalJson", config, result from hive.ranking_snapshots where cycle_id = ${cycleId}`,
  );
  return r ?? null;
}

export interface ActivityRow {
  signature: string;
  kind: string;
  asset: string;
  amount: string;
  cycleId: number | null;
  blockTime: string;
  confirmation: string;
  symbol: string | null;
}

export async function listActivity(db: Executor, opts: { kind?: string; mint?: string; limit?: number } = {}): Promise<ActivityRow[]> {
  const kind = opts.kind ? sql`and kind = ${opts.kind}` : sql``;
  const mint = opts.mint ? sql`and asset = ${opts.mint}` : sql``;
  return rows<ActivityRow>(
    db,
    sql`select a.*, md.symbol from (
      select signature, kind, asset, amount::text as amount, cycle_id as "cycleId", block_time as "blockTime", confirmation from hive.treasury_transactions
      union all
      select signature, 'buyback', mint, tokens_bought::text, cycle_id, block_time, 'confirmed' from hive.buyback_transactions
      union all
      select signature, 'burn', mint, amount::text, cycle_id, block_time, 'confirmed' from hive.burn_transactions
    ) a left join hive.token_metadata md on md.mint = a.asset
    where true ${kind} ${mint}
    order by "blockTime" desc limit ${Math.min(opts.limit ?? 100, 500)}`,
  );
}

export async function getTreasuryTotals(db: Executor) {
  const [r] = await rows<{ fees: string; spent: string; main: string; eco: string }>(
    db,
    sql`select
      (select coalesce(sum(amount),0)::text from hive.treasury_transactions where kind = 'fee_collection' and asset = 'SOL') as fees,
      (select coalesce(sum(spent_amount),0)::text from hive.buyback_transactions where spent_asset = 'SOL') as spent,
      (select coalesce(sum(spent_amount),0)::text from hive.buyback_transactions where spent_asset = 'SOL' and is_main_token) as main,
      (select coalesce(sum(spent_amount),0)::text from hive.buyback_transactions where spent_asset = 'SOL' and not is_main_token) as eco`,
  );
  return r;
}
