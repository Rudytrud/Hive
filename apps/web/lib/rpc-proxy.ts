/**
 * Same-origin JSON-RPC proxy rules. Pure, so tests can cover the allowlist without a server.
 * The upstream URL stays in the route handler and is never returned to the client.
 */

/** Methods the launch form, genesis helpers, and /admin/burn actually call through web3.js and the Pump SDK. */
export const RPC_METHODS = new Set([
  "getAccountInfo",
  "getMultipleAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getLatestBlockhash",
  "sendTransaction",
  "simulateTransaction",
  "getSignatureStatuses",
  "getFeeForMessage",
  "getMinimumBalanceForRentExemption",
  "getRecentPrioritizationFees",
  "getBlockHeight",
  "getGenesisHash",
  "getTransaction",
  "getSlot",
  "getEpochInfo",
]);

export const RPC_MAX_BYTES = 64_000;

export type RpcVerdict = { ok: true } | { ok: false; status: number; error: string };

export function assessRpcBody(raw: string, maxBytes = RPC_MAX_BYTES): RpcVerdict {
  if (raw.length > maxBytes) return { ok: false, status: 413, error: "Request body is too large." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: "Body is not JSON." };
  }
  if (Array.isArray(parsed)) return { ok: false, status: 400, error: "Batch requests are not accepted." };
  if (!parsed || typeof parsed !== "object") return { ok: false, status: 400, error: "Expected one JSON-RPC request." };
  const method = (parsed as { method?: unknown }).method;
  if (typeof method !== "string" || !RPC_METHODS.has(method)) return { ok: false, status: 403, error: "Method is not allowed." };
  return { ok: true };
}

const hits = new Map<string, { n: number; reset: number }>();

/** True when this IP may make another call. Fixed window, in memory, per instance. */
export function allowRpc(ip: string, now: number, limit = 60, windowMs = 60_000): boolean {
  const row = hits.get(ip);
  if (!row || now >= row.reset) {
    hits.set(ip, { n: 1, reset: now + windowMs });
    return true;
  }
  if (row.n >= limit) return false;
  row.n += 1;
  return true;
}

export function resetRpcLimits(): void {
  hits.clear();
}

export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}
