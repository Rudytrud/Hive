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

export const pairedTokenSchema = z.object({
  name: z.string().trim().min(1).max(32),
  symbol: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9]+$/, "letters and digits only"),
  uri,
  /** Whole $HIVE spent on the creator's first buy, inside the create transaction. "0" = no dev buy. */
  devBuyHive: amount(6).default("0"),
  /** Share of this coin's creator fees routed to the Hive vault, in basis points. */
  treasuryShareBps: z.number().int().min(0).max(10_000).default(2000),
  placeholderMetadata: z.boolean().optional(),
});

export const genesisConfigSchema = z
  .object({
    $comment: z.string().optional(),
    hive: z
      .object({
        name: z.string().trim().min(1).max(32),
        symbol: z.string().trim().min(1).max(10),
        uri,
        /** SOL spent on the $HIVE dev buy right after its create. It must cover every paired dev buy below. */
        devBuySol: amount(9).default("0"),
        placeholder: z.boolean().optional(),
      })
      .optional(),
    pairedTokens: z.array(pairedTokenSchema).max(10),
  })
  .superRefine((c, ctx) => {
    const seen = new Set<string>();
    c.pairedTokens.forEach((t, i) => {
      const key = t.symbol.toUpperCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["pairedTokens", i, "symbol"], message: `duplicate ticker ${t.symbol}` });
      seen.add(key);
      if (c.hive && key === c.hive.symbol.toUpperCase()) ctx.addIssue({ code: "custom", path: ["pairedTokens", i, "symbol"], message: "a paired token cannot reuse the $HIVE ticker" });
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
  return [
    { address: creator, shareBps: 10_000 - treasuryShareBps },
    { address: treasury, shareBps: treasuryShareBps },
  ].filter((s) => s.shareBps > 0);
}
