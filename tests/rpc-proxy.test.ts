import { describe, expect, it } from "vitest";
import { allowRpc, assessRpcBody, resetRpcLimits, RPC_METHODS } from "../apps/web/lib/rpc-proxy";

const call = (method: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] });

describe("rpc proxy allowlist", () => {
  it("allows the methods the wallet pages use", () => {
    for (const method of ["getLatestBlockhash", "getAccountInfo", "sendTransaction", "simulateTransaction", "getSignatureStatuses", "getMultipleAccounts"]) {
      expect(RPC_METHODS.has(method)).toBe(true);
      expect(assessRpcBody(call(method))).toEqual({ ok: true });
    }
  });
  it("rejects a method that is not on the list", () => {
    expect(assessRpcBody(call("getProgramAccounts"))).toEqual({ ok: false, status: 403, error: "Method is not allowed." });
    expect(assessRpcBody(call("requestAirdrop"))).toMatchObject({ ok: false, status: 403 });
  });
  it("rejects batches, non-json, and oversized bodies", () => {
    expect(assessRpcBody(JSON.stringify([JSON.parse(call("getSlot"))]))).toMatchObject({ ok: false, status: 400 });
    expect(assessRpcBody("not json")).toMatchObject({ ok: false, status: 400 });
    expect(assessRpcBody(call("getSlot"), 8)).toMatchObject({ ok: false, status: 413 });
  });
  it("limits an IP inside the window", () => {
    resetRpcLimits();
    expect(allowRpc("1.2.3.4", 1_000, 2, 60_000)).toBe(true);
    expect(allowRpc("1.2.3.4", 1_100, 2, 60_000)).toBe(true);
    expect(allowRpc("1.2.3.4", 1_200, 2, 60_000)).toBe(false);
    expect(allowRpc("5.6.7.8", 1_200, 2, 60_000)).toBe(true);
    expect(allowRpc("1.2.3.4", 61_000, 2, 60_000)).toBe(true);
  });
});
