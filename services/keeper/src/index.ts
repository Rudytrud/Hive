import { allocate, type AllocationConfig, type CycleState } from "@hive/shared";
import { canonicalize, rank, type RankingConfig, type RankingResult, type Snapshot } from "@hive/ranking";

/**
 * Keeper core. Everything chain- or database-specific sits behind two interfaces
 * so the cycle logic can be tested for restarts, retries and duplicates without a network.
 */

export interface VaultView {
  paused: boolean;
  openCycleId: number | null;
  nextCycleId: number;
  lastCycleTs: number;
  /** Lamports above the rent floor. */
  availableLamports: bigint;
  hiveBalance: bigint;
}

export interface CycleView {
  id: number;
  targets: string[];
  mainSolBudget: bigint;
  slotSolBudget: bigint;
  solSpentMain: bigint;
  solSpentTarget: bigint[];
  hiveToBurn: bigint;
  hiveForTarget: bigint[];
  childBought: bigint[];
  childBurned: bigint[];
  finalized: boolean;
}

export type TxStatus = "confirmed" | "failed" | "unknown";
export type OnSigned = (signature: string) => Promise<void>;

export interface ChainClient {
  now(): number;
  currentSlot(): Promise<number>;
  vault(): Promise<VaultView>;
  cycle(id: number): Promise<CycleView | null>;
  status(signature: string): Promise<TxStatus>;
  /**
   * Each signs, calls onSigned(signature) BEFORE broadcasting, then sends.
   * Returns the signature, or null when there was nothing to do.
   */
  collectFees(onSigned: OnSigned): Promise<string | null>;
  commitTargets(snapshotHash: string, targets: string[], onSigned: OnSigned): Promise<string>;
  buyHive(cycleId: number, leg: number | "main", maxLamports: bigint, onSigned: OnSigned): Promise<string | null>;
  buyTarget(cycleId: number, index: number, maxHive: bigint, onSigned: OnSigned): Promise<string | null>;
  reassignToBurn(cycleId: number, index: number, onSigned: OnSigned): Promise<string>;
  burnHive(cycleId: number, onSigned: OnSigned): Promise<string | null>;
  burnTarget(cycleId: number, index: number, onSigned: OnSigned): Promise<string | null>;
  finalize(cycleId: number, onSigned: OnSigned): Promise<string>;
}

export interface Execution {
  cycleId: number;
  step: string;
  status: "started" | "sent" | "confirmed" | "failed";
  signature: string | null;
  attempts: number;
  error: string | null;
}

export interface Store {
  getExecution(cycleId: number, step: string): Promise<Execution | null>;
  putExecution(e: Execution): Promise<void>;
  saveSnapshot(cycleId: number, canonicalJson: string, result: RankingResult, config: RankingConfig): Promise<void>;
  getSnapshot(cycleId: number): Promise<{ canonicalJson: string; result: RankingResult } | null>;
  setCycleState(cycleId: number, state: CycleState, failure?: string): Promise<void>;
}

export interface KeeperConfig {
  dryRun: boolean;
  minVaultLamports: bigint;
  minIntervalSeconds: number;
  maxSpendLamports: bigint;
  allocation: AllocationConfig;
  ranking: RankingConfig;
  maxAttempts: number;
  backoffMs: (attempt: number) => number;
}

export interface Deps {
  chain: ChainClient;
  store: Store;
  config: KeeperConfig;
  buildSnapshot: (takenAtSlot: number) => Promise<Snapshot>;
  log: (event: string, data?: Record<string, unknown>) => void;
  sleep: (ms: number) => Promise<void>;
  /** Errors that must stop the process instead of being retried (used to model crashes in tests). */
  fatal?: (err: unknown) => boolean;
}

export const expBackoff = (baseMs = 1000, capMs = 60_000) => (attempt: number) =>
  Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));

export class StepFailed extends Error {
  constructor(public step: string, message: string) {
    super(`${step}: ${message}`);
  }
}

/**
 * Run one on-chain action at most once per (cycle, step).
 * A recorded signature is always resolved before anything is sent again, so a
 * crash between "sent" and "confirmed" can never produce a second transaction.
 */
export async function runStep(
  deps: Deps,
  cycleId: number,
  step: string,
  send: (onSigned: OnSigned) => Promise<string | null>,
): Promise<void> {
  const { store, chain, config, log, sleep } = deps;
  for (;;) {
    const prev = await store.getExecution(cycleId, step);
    if (prev?.status === "confirmed") return;
    const attempts = prev?.attempts ?? 0;

    if (prev?.status === "sent" && prev.signature) {
      const st = await chain.status(prev.signature);
      if (st === "confirmed") {
        await store.putExecution({ ...prev, status: "confirmed", error: null });
        log("step.confirmed", { cycleId, step, signature: prev.signature, recovered: true });
        return;
      }
      if (st === "unknown") {
        // Still in flight or the RPC cannot say. Wait; never resend on a guess.
        await sleep(config.backoffMs(attempts || 1));
        continue;
      }
      await store.putExecution({ ...prev, status: "failed", error: "transaction failed on chain" });
      continue;
    }

    if (attempts >= config.maxAttempts) throw new StepFailed(step, prev?.error ?? "attempt limit reached");
    if (attempts > 0) await sleep(config.backoffMs(attempts));

    await store.putExecution({ cycleId, step, status: "started", signature: null, attempts: attempts + 1, error: null });
    try {
      // The signature is stored before the transaction is broadcast, so a crash or
      // a lost RPC response can always be resolved by looking the signature up.
      const signature = await send((sig) =>
        store.putExecution({ cycleId, step, status: "sent", signature: sig, attempts: attempts + 1, error: null }),
      );
      if (signature === null) {
        await store.putExecution({ cycleId, step, status: "confirmed", signature: null, attempts: attempts + 1, error: null });
        log("step.noop", { cycleId, step });
        return;
      }
      await store.putExecution({ cycleId, step, status: "sent", signature, attempts: attempts + 1, error: null });
      log("step.sent", { cycleId, step, signature });
    } catch (err) {
      if (deps.fatal?.(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      const now = await store.getExecution(cycleId, step);
      if (now?.status === "sent" && now.signature) {
        // Broadcast may have happened. Loop back and resolve the signature first.
        log("step.uncertain", { cycleId, step, signature: now.signature, error: message });
        continue;
      }
      await store.putExecution({ cycleId, step, status: "failed", signature: null, attempts: attempts + 1, error: message });
      log("step.error", { cycleId, step, attempt: attempts + 1, error: message });
    }
  }
}

export type TickOutcome =
  | { kind: "paused" }
  | { kind: "waiting"; reason: string }
  | { kind: "dry_run"; targets: string[]; snapshotHash: string }
  | { kind: "completed"; cycleId: number; targets: string[] };

/** One pass. Safe to call again at any point; it resumes whatever is open. */
export async function tick(deps: Deps): Promise<TickOutcome> {
  const { chain, store, config, log } = deps;
  let vault = await chain.vault();
  if (vault.paused) return { kind: "paused" };

  let cycleId = vault.openCycleId;
  if (cycleId === null) {
    // A crash right after finalize landed leaves local state behind the chain. Reconcile first.
    const prevId = vault.nextCycleId - 1;
    const prevFinalize = prevId >= 0 ? await store.getExecution(prevId, "finalize") : null;
    if (prevFinalize && prevFinalize.status !== "confirmed") {
      const prev = await chain.cycle(prevId);
      if (prev?.finalized) {
        await store.putExecution({ ...prevFinalize, status: "confirmed", error: null });
        await store.setCycleState(prevId, "accumulating");
        log("cycle.completed", { cycleId: prevId, targets: prev.targets, recovered: true });
        return { kind: "completed", cycleId: prevId, targets: prev.targets };
      }
    }

    // Fees are swept before the balance check so the cycle sees them.
    const feeStep = `collect_fees@${vault.nextCycleId}`;
    await runStep(deps, vault.nextCycleId, feeStep, (s) => (config.dryRun ? Promise.resolve(null) : chain.collectFees(s)));
    vault = await chain.vault();

    if (vault.availableLamports < config.minVaultLamports) {
      return { kind: "waiting", reason: "Vault balance is below the cycle minimum." };
    }
    if (chain.now() - vault.lastCycleTs < config.minIntervalSeconds) {
      return { kind: "waiting", reason: "Minimum time between cycles has not passed." };
    }

    cycleId = vault.nextCycleId;
    await store.setCycleState(cycleId, "ranking");
    let saved = await store.getSnapshot(cycleId);
    if (!saved) {
      const snapshot = await deps.buildSnapshot(await chain.currentSlot());
      const result = rank(snapshot, config.ranking);
      await store.saveSnapshot(cycleId, canonicalize(snapshot), result, config.ranking);
      saved = { canonicalJson: canonicalize(snapshot), result };
      log("ranking.done", { cycleId, hash: result.snapshotHash, targets: result.targets });
    }
    if (config.dryRun) {
      return { kind: "dry_run", targets: saved.result.targets, snapshotHash: saved.result.snapshotHash };
    }
    await store.setCycleState(cycleId, "committing");
    const { snapshotHash, targets } = saved.result;
    await runStep(deps, cycleId, "commit", (s) => chain.commitTargets(snapshotHash, targets, s));
  }

  const id = cycleId;
  try {
    let cy = await requireCycle(chain, id);
    await store.setCycleState(id, "buying");

    // Budgets come from the chain, never recomputed here. The local allocation is a cross-check only.
    const expected = allocate(cy.mainSolBudget + cy.slotSolBudget * 3n, cy.targets.length, config.allocation);
    if (expected.hive < cy.mainSolBudget) log("allocation.mismatch", { cycleId: id });

    const mainLeft = cy.mainSolBudget - cy.solSpentMain;
    if (mainLeft > 0n) await runStep(deps, id, "buy_hive_main", (s) => chain.buyHive(id, "main", mainLeft, s));

    for (let i = 0; i < cy.targets.length; i++) {
      const left = cy.slotSolBudget - cy.solSpentTarget[i];
      if (left > 0n) await runStep(deps, id, `buy_hive_leg_${i}`, (s) => chain.buyHive(id, i, left, s));
    }
    cy = await requireCycle(chain, id);
    for (let i = 0; i < cy.targets.length; i++) {
      const hive = cy.hiveForTarget[i];
      if (hive === 0n) continue;
      try {
        await runStep(deps, id, `buy_target_${i}`, (s) => chain.buyTarget(id, i, hive, s));
      } catch (err) {
        if (deps.fatal?.(err)) throw err;
        // A target that cannot be bought does not block the cycle: its $HIVE is burned instead.
        log("target.unbuyable", { cycleId: id, index: i, error: String(err) });
        await runStep(deps, id, `reassign_${i}`, (s) => chain.reassignToBurn(id, i, s));
      }
    }

    await store.setCycleState(id, "burning");
    cy = await requireCycle(chain, id);
    if (cy.hiveToBurn > 0n) await runStep(deps, id, "burn_hive", (s) => chain.burnHive(id, s));
    for (let i = 0; i < cy.targets.length; i++) {
      if (cy.childBought[i] > cy.childBurned[i]) await runStep(deps, id, `burn_target_${i}`, (s) => chain.burnTarget(id, i, s));
    }

    await store.setCycleState(id, "finalizing");
    await runStep(deps, id, "finalize", (s) => chain.finalize(id, s));
    await store.setCycleState(id, "accumulating");
    log("cycle.completed", { cycleId: id, targets: cy.targets });
    return { kind: "completed", cycleId: id, targets: cy.targets };
  } catch (err) {
    await store.setCycleState(id, "failed", err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function requireCycle(chain: ChainClient, id: number): Promise<CycleView> {
  const cy = await chain.cycle(id);
  if (!cy) throw new Error(`cycle ${id} account not found`);
  return cy;
}

/** Try each RPC in order; move on only for transport errors. */
export async function withFailover<T>(urls: string[], fn: (url: string) => Promise<T>, log?: Deps["log"]): Promise<T> {
  if (urls.length === 0) throw new Error("no RPC URL configured");
  let last: unknown;
  for (const url of urls) {
    try {
      return await fn(url);
    } catch (err) {
      last = err;
      log?.("rpc.failover", { host: safeHost(url), error: err instanceof Error ? err.message : String(err) });
    }
  }
  throw last;
}

const safeHost = (url: string) => {
  try {
    return new URL(url).host; // never log the path or query: they carry API keys
  } catch {
    return "invalid-url";
  }
};
