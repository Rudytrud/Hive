import { z } from "zod";

const httpsUrl = z
  .string()
  .trim()
  .max(200)
  .refine((v) => v === "" || /^https:\/\/[^\s]+\.[^\s]+$/i.test(v), "Use a full https:// link.");

export const launchSchema = z.object({
  name: z.string().trim().min(1, "Give the token a name.").max(32, "Names can be at most 32 characters."),
  symbol: z
    .string()
    .trim()
    .min(1, "Give the token a ticker.")
    .max(10, "Tickers can be at most 10 characters.")
    .regex(/^[A-Za-z0-9]+$/, "Tickers use letters and numbers only."),
  description: z.string().trim().max(500, "Descriptions can be at most 500 characters."),
  website: httpsUrl,
  x: httpsUrl.refine((v) => v === "" || /^https:\/\/(x|twitter)\.com\//i.test(v), "Use an x.com link."),
  telegram: httpsUrl.refine((v) => v === "" || /^https:\/\/t\.me\//i.test(v), "Use a t.me link."),
  initialBuy: z.string().trim().regex(/^\d*(\.\d{0,6})?$/, "Enter a number with up to 6 decimals."),
});
export type LaunchInput = z.infer<typeof launchSchema>;

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export function imageProblem(file: { type: string; size: number } | null): string | null {
  if (!file) return "Add an image for the token.";
  if (!IMAGE_TYPES.includes(file.type)) return "Use a PNG, JPG, WebP or GIF image.";
  if (file.size > IMAGE_MAX_BYTES) return "The image is larger than 2 MB. Use a smaller file.";
  return null;
}

/** "12.5" -> 12500000n (6 decimals), without floats. */
export function parseTokenAmount(text: string, decimals = 6): bigint {
  const [whole = "", frac = ""] = text.trim().split(".");
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0").slice(0, decimals) || "0");
}
