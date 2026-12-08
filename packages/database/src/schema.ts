import { bigint, boolean, integer, jsonb, numeric, pgSchema, primaryKey, text, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";

/**
 * Indexed view of on-chain state. The chain is the source of truth; every row
 * here can be rebuilt from it. Amounts are numeric(40,0) base units, read as strings
 * and handled as bigint in code. Never floats.
 */
export const hive = pgSchema("hive");

const amount = (name: string) => numeric(name, { precision: 40, scale: 0 });
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const tokens = hive.table(
  "tokens",
  {
    mint: text("mint").primaryKey(),
    quoteMint: text("quote_mint").notNull(),
    depth: integer("depth").notNull(),
    mayhem: boolean("mayhem").notNull().default(false),
    creator: text("creator").notNull(),
    bondingCurve: text("bonding_curve").notNull(),
    tokenProgram: text("token_program").notNull(),
    decimals: integer("decimals").notNull(),
    createdSignature: text("created_signature").notNull(),
    createdSlot: bigint("created_slot", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull(),
    launchedViaHive: boolean("launched_via_hive").notNull().default(false),
    /** Set only after the curve account was read and its quote mint matched $HIVE. */
    pairingVerifiedAt: ts("pairing_verified_at"),
  },
  (t) => [uniqueIndex("tokens_created_sig").on(t.createdSignature), index("tokens_quote").on(t.quoteMint)],
);

export const tokenMetadata = hive.table("token_metadata", {
  mint: text("mint").primaryKey().references(() => tokens.mint),
  name: text("name").notNull(),
  symbol: text("symbol").notNull(),
  uri: text("uri").notNull(),
  image: text("image"),
  description: text("description"),
  website: text("website"),
  x: text("x"),
  telegram: text("telegram"),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
});

export const markets = hive.table("markets", {
  mint: text("mint").primaryKey().references(() => tokens.mint),
  venue: text("venue").notNull().default("curve"), // curve | pumpswap
  pool: text("pool"),
  complete: boolean("complete").notNull().default(false),
  migratedSignature: text("migrated_signature"),
  virtualTokenReserves: amount("virtual_token_reserves"),
  virtualQuoteReserves: amount("virtual_quote_reserves"),
  realTokenReserves: amount("real_token_reserves"),
  realQuoteReserves: amount("real_quote_reserves"),
  /** Bonding progress in basis points, derived from reserves. */
  bondingProgressBps: integer("bonding_progress_bps"),
  updatedSlot: bigint("updated_slot", { mode: "number" }).notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const trades = hive.table(
  "trades",
  {
    signature: text("signature").notNull(),
    ixIndex: integer("ix_index").notNull(),
    mint: text("mint").notNull().references(() => tokens.mint),
    wallet: text("wallet").notNull(),
    isBuy: boolean("is_buy").notNull(),
    tokenAmount: amount("token_amount").notNull(),
    quoteAmount: amount("quote_amount").notNull(),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: ts("block_time").notNull(),
  },
  (t) => [primaryKey({ columns: [t.signature, t.ixIndex] }), index("trades_mint_slot").on(t.mint, t.slot)],
);

export const priceSnapshots = hive.table(
  "price_snapshots",
  {
    mint: text("mint").notNull().references(() => tokens.mint),
    bucket: ts("bucket").notNull(), // start of a 1-minute bucket
    /** Price as quote base units per 1e9 token base units, integer. */
    open: amount("open").notNull(),
    high: amount("high").notNull(),
    low: amount("low").notNull(),
    close: amount("close").notNull(),
    volumeQuote: amount("volume_quote").notNull(),
  },
  (t) => [primaryKey({ columns: [t.mint, t.bucket] })],
);

export const cycles = hive.table("cycles", {
  id: bigint("id", { mode: "number" }).primaryKey(), // on-chain cycle index
  state: text("state").notNull(),
  cycleAccount: text("cycle_account"),
  snapshotHash: text("snapshot_hash"),
  budgetLamports: amount("budget_lamports"),
  spentLamports: amount("spent_lamports").notNull().default("0"),
  startedAt: ts("started_at").notNull().defaultNow(),
  finalizedAt: ts("finalized_at"),
  commitSignature: text("commit_signature"),
  finalizeSignature: text("finalize_signature"),
  failure: text("failure"),
});

export const rankingSnapshots = hive.table("ranking_snapshots", {
  cycleId: bigint("cycle_id", { mode: "number" }).primaryKey().references(() => cycles.id),
  strategy: text("strategy").notNull(),
  hash: text("hash").notNull(),
  /** The exact canonical JSON that was hashed. Served for download. */
  canonicalJson: text("canonical_json").notNull(),
  config: jsonb("config").notNull(),
  result: jsonb("result").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const eligibilityRecords = hive.table(
  "eligibility_records",
  {
    cycleId: bigint("cycle_id", { mode: "number" }).notNull().references(() => cycles.id),
    mint: text("mint").notNull(),
    eligible: boolean("eligible").notNull(),
    reason: text("reason"),
    realBuyers: integer("real_buyers").notNull(),
    volume: amount("volume").notNull(),
    score: amount("score").notNull(),
    rank: integer("rank"),
    selected: boolean("selected").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.cycleId, t.mint] }), index("eligibility_mint").on(t.mint)],
);

export const treasuryTransactions = hive.table(
  "treasury_transactions",
  {
    signature: text("signature").notNull(),
    ixIndex: integer("ix_index").notNull().default(0),
    kind: text("kind").notNull(), // fee_collection | treasury_deposit | ranking_commit | config_change | pause | cycle_complete
    asset: text("asset").notNull(), // "SOL" or a mint address
    amount: amount("amount").notNull().default("0"),
    cycleId: bigint("cycle_id", { mode: "number" }),
    detail: jsonb("detail"),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: ts("block_time").notNull(),
    confirmation: text("confirmation").notNull().default("confirmed"),
  },
  (t) => [primaryKey({ columns: [t.signature, t.ixIndex] }), index("treasury_kind_time").on(t.kind, t.blockTime)],
);

export const buybacks = hive.table(
  "buyback_transactions",
  {
    signature: text("signature").primaryKey(),
    cycleId: bigint("cycle_id", { mode: "number" }).notNull().references(() => cycles.id),
    mint: text("mint").notNull(),
    isMainToken: boolean("is_main_token").notNull(),
    spentAsset: text("spent_asset").notNull(),
    spentAmount: amount("spent_amount").notNull(),
    tokensBought: amount("tokens_bought").notNull(),
    venue: text("venue").notNull(),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: ts("block_time").notNull(),
  },
  (t) => [index("buybacks_mint").on(t.mint), index("buybacks_cycle").on(t.cycleId)],
);

export const burns = hive.table(
  "burn_transactions",
  {
    signature: text("signature").primaryKey(),
    cycleId: bigint("cycle_id", { mode: "number" }).notNull().references(() => cycles.id),
    mint: text("mint").notNull(),
    isMainToken: boolean("is_main_token").notNull(),
    amount: amount("amount").notNull(),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: ts("block_time").notNull(),
  },
  (t) => [index("burns_mint").on(t.mint), index("burns_cycle").on(t.cycleId)],
);

export const configHistory = hive.table("protocol_config_history", {
  version: integer("version").primaryKey(),
  config: jsonb("config").notNull(),
  proposedSignature: text("proposed_signature"),
  appliedSignature: text("applied_signature").notNull(),
  appliedAt: ts("applied_at").notNull(),
});

export const indexerCheckpoints = hive.table("indexer_checkpoints", {
  stream: text("stream").primaryKey(),
  lastSignature: text("last_signature"),
  lastSlot: bigint("last_slot", { mode: "number" }).notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** One row per (cycle, step). The unique key is what makes keeper steps idempotent. */
export const keeperExecutions = hive.table(
  "keeper_executions",
  {
    cycleId: bigint("cycle_id", { mode: "number" }).notNull(),
    step: text("step").notNull(),
    status: text("status").notNull(), // started | sent | confirmed | failed
    signature: text("signature"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    payload: jsonb("payload"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.cycleId, t.step] })],
);

export const launchAttempts = hive.table("launch_attempts", {
  mint: text("mint").primaryKey(),
  creator: text("creator").notNull(),
  metadataUri: text("metadata_uri").notNull(),
  status: text("status").notNull().default("prepared"), // prepared | confirmed | failed
  signature: text("signature"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/**
 * Self-hosted token metadata for deployments without IPFS pinning (METADATA_STORAGE=database, meant for devnet
 * and previews). Served from /api/metadata/<id> and /api/metadata/<id>/image. The image is base64 so the row
 * stays plain JSON-friendly; uploads are capped by the launch form's image limit.
 */
export const metadataBlobs = hive.table("metadata_blobs", {
  id: text("id").primaryKey(),
  metadata: jsonb("metadata").notNull(),
  imageType: text("image_type").notNull(),
  imageBase64: text("image_base64").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});
