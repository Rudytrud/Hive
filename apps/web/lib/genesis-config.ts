import { z } from "zod";

/**
 * config/genesis-paired-tokens.json: the coins Hive launches together with $HIVE ("genesis").
 * Pure parsing and validation, shared by the devnet script, the admin page and the tests.
 */
const amount = (decimals: number) =>
  z
    .string()
    .regex(new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`), `a decimal amount with at most ${decimals} decimals`);

const uri = z
  .string()
  .max(200)
  .refine((u) => u.startsWith("/") || /^https:\/\//.test(u), "an https:// URL or a path starting with / (resolved against the site URL)");

const address = z.string().refine((v) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v), "a base58 address");

export const pairedTokenSchema = z.object({
  name: z.string().trim().min(1).max(32),
  symbol: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9]+$/, "letters and digits only"),
  uri,
  /**
   * Dev buy worth this many SOL (mainnet: "0.5"): one atomic Pump multi-hop swap SOL -> $HIVE -> this coin, so exactly the
   * $HIVE bought with that SOL is spent on the coin, nothing left over, nothing held in between. "0" = none.
   */
  devBuySol: amount(9).default("0"),
  /** Alternative: dev buy paid with $HIVE the wallet already holds, in whole $HIVE. "0" = none. Not together with devBuySol. */
  devBuyHive: amount(6).default("0"),
  /** Share of this coin's creator fees routed to the Hive vault, in basis points. */
  treasuryShareBps: z.number().int().min(0).max(10_000).default(2000),
  placeholderMetadata: z.boolean().optional(),
  /** Mainnet mint, once the coin exists. Launch still creates from a fresh key when this is absent. */
  mint: address.optional(),
  /** Site image under apps/web/public, for example /genesis/bee.png. */
  image: z.string().regex(/^\/genesis\/[a-z0-9]+\.png$/, "a /genesis/*.png path").optional(),
});

const perNetwork = z.object({ "mainnet-beta": address.optional(), devnet: address.optional() }).strict();

export const genesisConfigSchema = z
  .object({
    $comment: z.string().optional(),
    /**
     * $HIVE is launched OUTSIDE Hive (Pip uses Proxima on Pump.fun, SOL-paired, from his own wallet). Genesis only
     * launches the paired coins, quoted in that existing coin.
     */
    hive: z
      .object({
        /** $HIVE's mint. Unknown until Pip launches it: leave out and pass HIVE_MINT / fill the admin page input. */
        mint: address.nullish().transform((v) => v ?? undefined),
        /** The wallet that created $HIVE on each network and must own its fee sharing. Used to confirm WHO set the vault as shareholder. */
        creator: perNetwork.default({}),
      })
      .default({}),
    /** Which wallet signs the BEE/HONEY launches, per network. Separate from hive.creator on purpose (undecided). Unset = whoever connects. */
    launchWallet: perNetwork.default({}),
    pairedTokens: z.array(pairedTokenSchema).max(10),
  })
  .superRefine((c, ctx) => {
    const seen = new Set<string>();
    c.pairedTokens.forEach((t, i) => {
      const key = t.symbol.toUpperCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["pairedTokens", i, "symbol"], message: `duplicate ticker ${t.symbol}` });
      seen.add(key);
      if (Number(t.devBuySol) > 0 && Number(t.devBuyHive) > 0) ctx.addIssue({ code: "custom", path: ["pairedTokens", i], message: "set devBuySol or devBuyHive, not both" });
      if (key === "HIVE") ctx.addIssue({ code: "custom", path: ["pairedTokens", i, "symbol"], message: "a paired token cannot reuse the $HIVE ticker" });
    });
  });

export type GenesisConfig = z.infer<typeof genesisConfigSchema>;
export type PairedTokenConfig = z.infer<typeof pairedTokenSchema>;

export function parseGenesisConfig(raw: unknown): GenesisConfig {
  const r = genesisConfigSchema.safeParse(raw);
  if (!r.success) throw new Error(`Invalid genesis config: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data;
}

/** "1.5" with 6 decimals -> 1_500_000n. Input already validated by the schema. */
export function toBaseUnits(value: string, decimals: number): bigint {
  const [whole, frac = ""] = value.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

/** Resolves a config uri ("/genesis/bee.json") against the site URL. */
export function resolveUri(uri: string, appUrl: string | undefined): string {
  if (!uri.startsWith("/")) return uri;
  if (!appUrl) throw new Error(`Metadata uri ${uri} is relative, but no site URL is set (APP_URL / NEXT_PUBLIC_APP_URL).`);
  return appUrl.replace(/\/$/, "") + uri;
}

/** $HIVE base units the paired dev buys need, slippage included (planLaunch checks the same bound). */
export function hiveNeededForDevBuys(cfg: GenesisConfig, slippagePct = 3): bigint {
  return cfg.pairedTokens.reduce((s, t) => s + (toBaseUnits(t.devBuyHive, 6) * BigInt(100 + slippagePct)) / 100n, 0n);
}

/** Fee-share recipients for a paired coin; a 0 bps holder is dropped (Pump rejects zero shares). */
export function pairedShareholders<T>(creator: T, treasury: T, treasuryShareBps: number): { address: T; shareBps: number }[] {
  // Fee wallet = launch wallet (mainnet: both 73ko): one shareholder with 100%. The sharing config is still set, so each
  // coin's fees are distributed per mint and /admin/burn can count exactly 20% of each coin's fees (and 100% of $HIVE's).
  if (String(creator) === String(treasury)) return [{ address: creator, shareBps: 10_000 }];
  return [
    { address: creator, shareBps: 10_000 - treasuryShareBps },
    { address: treasury, shareBps: treasuryShareBps },
  ].filter((s) => s.shareBps > 0);
}
