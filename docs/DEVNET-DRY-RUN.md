# Devnet dry run: 2026-12-07

What was run, what it proved, what it fixed, and what is still open. Throwaway devnet keys only. No mainnet transactions and no real funds.

## Environment

- Toolchain: Anchor 0.31.1, Agave 2.2.14 (`cargo-build-sbf`), Node 24, pnpm 10.28, Postgres 17.
- Chain: a local **surfpool** fork of Solana devnet, `surfpool start -u <devnet RPC>`. It runs the **real devnet Pump program** (`6EF8…F6P`), the pump-fees program (`pfee…VZ`) and their global/fee-config accounts, which it loads lazily from devnet. The fork was used because a real devnet deploy needs about 3.3 devnet SOL of program rent and the faucets were rate-limited (only 1 SOL arrived). The transactions are real Solana transactions executed against real program bytecode. They live in the fork's ledger, not on public devnet, so explorer links do not resolve.
- Program built with `declare_id` set to a throwaway key: `AprRNGg47MfMgFJ9b7b5GHiGfaRjCNHCm4iPsKSdvZRv`. Vault PDA: `9prphjchRHLMqxtphc7nsDLadTK8y2Gd27qnWh8jVpdb`.

## Results

| Check | Result |
|---|---|
| `pnpm test` (ranking, keeper, indexer, database) | 34/34 pass. That is 30 existing tests plus 4 new keeper tests. |
| `cargo test -p hive-vault` (LiteSVM + unit) | 11/11 pass |
| Pump on devnet allows coins quoted in a pump coin | yes, `Global.maxCurveDepth = 2` |
| Test $HIVE (SOL-quoted) and 4 coins quoted in it, created through Pump `create_v2` | ok |
| `initialize` with the Pump `buy_v2` discriminator `b817ee6167c5d33d` | ok |
| Creator fees of test $HIVE routed 100% to the vault (`createFeeSharingConfig` + `updateFeeShares`) | ok. The keeper's `collect_fees` swept 0.00132 SOL of real creator fees into the vault. |
| Cycle 0 (scripted, `scripts/devnet.ts`): commit, buy $HIVE (main), buy $HIVE (child leg), buy child with $HIVE, reassign leftover, burn $HIVE, burn child, finalize | ok after the fixes below |
| Indexer from an empty DB: discovers all 4 paired coins with metadata, trades, buybacks, burns, cycles, fee collection, deposits | ok |
| Keeper dry run: ranking from indexed trades | ok. The 4 coins had 6/4/3/2 real buyers and ranked 1–4; the top 3 were selected. The vault's own buy was excluded. |
| Keeper live cycle 1, fully automatic (`services/keeper/src/main.ts`) | ok. Budget 0.2 SOL (the cap): main 100,000,001 lamports (50% + 1 lamport of dust), 3 slots of 33,333,333 (16.67% each). Spent 97.09M / 32.36M / 32.36M / 32.36M (the keeper leaves slippage headroom). All bought $HIVE and all 3 paired coins were burned in full, and the cycle finalized. |
| $HIVE graduates (its devnet curve completed during seeding) | the keeper used to wedge forever. It now finishes the open cycle, keeps the SOL, and stops opening cycles. |
| Site (`next build && next start`) against the fork and DB | `/api/health` → `live`, no blockers, database true. Explore, treasury, activity, flywheel, coin pages and snapshot API all show the real indexed data. |

## Fixed

1. **Transactions over 1232 bytes** (`devnet.ts`, `chain.ts`). Pump create+buy and the vault buy with a forwarded Pump buy did not fit. The create and buy are now split, the ATA creation moved to its own transaction, and an optional `KEEPER_LOOKUP_TABLE` was added. Oversized transactions now fail with a clear message.
2. **`buy_target` reverted with OverBudget on a coin's first buy.** A Pump buy quoted in $HIVE creates up to 4 fee/creator token accounts and bills the buyer (the vault) about 2 mSOL each, more than the `buy_target` SOL allowance. The keeper now pre-creates those accounts and pays the rent itself.
3. **A buy left $HIVE earmarked, so the cycle could never finalize.** `buy_target` quotes under the earmark for slippage, and the leftover blocked `finalize_cycle` (UnburnedTokens). The keeper now reassigns leftovers to the burn before burning. Burns are re-checked against the chain, so a burn step confirmed earlier cannot hide tokens that became burnable later.
4. **A step that failed simulation hung forever.** The signature was recorded before simulation, so a transaction that was never broadcast stayed "unknown" for good. The keeper now simulates first. Separately, a signature the cluster never saw is treated as failed once its blockhash must have expired (180 s).
5. **The vault counted as a "real buyer" in ranking.** Its own buybacks would raise a target's rank in the next cycle. The vault and keeper wallets are now excluded from snapshots.
6. **Missing $HIVE fee-sharing config killed every cycle** (`collect_fees` threw). It is now a no-op, and the cycle runs on what the vault holds.
7. **$HIVE graduated to PumpSwap, so the keeper wedged.** It now skips $HIVE legs it cannot buy, finalizes, and stops opening cycles (`canBuyHive`).
8. **Indexer only knew coins registered through `/api/launch/confirm`.** The "backfill script" it referred to did not exist. The indexer now discovers every $HIVE-quoted Pump curve itself, learns the mint from the create transaction, and reads name, symbol and uri from the Token-2022 metadata.
9. **Indexer accounting.** SOL spent on target legs was shown as "Spent on $HIVE". Creator-fee sweeps and deposits into the vault were not indexed, so "Lifetime fees collected" stayed 0.
10. Added the devnet helpers `scripts/devnet-fee-sharing.ts` and `scripts/seed-devnet-trades.ts`, plus keeper env `RANKING_MIN_REAL_BUYERS` / `RANKING_MIN_AGE_SLOTS`. These are overrides for devnet only; leave them unset on mainnet.

## Not tested, and what that means

- **Public devnet deployment.** Blocked on devnet SOL (about 4 SOL needed). It is the same program and the same Pump bytecode, so the only difference is the cluster. To run it: fund `DmCmU8B9zmQH334k5MfXTDELbiymjoWtBRKHVq79b6Wc` (or your own devnet wallet) from https://faucet.solana.com, then run `scripts/devnet/deploy.sh`.
- **PumpSwap (graduated coins).** Not implemented in the keeper, and **not safe to enable in the program as written** (see the security review). On mainnet, once $HIVE graduates (about 85 SOL of buys), the flywheel stops buying $HIVE. Graduated targets get their $HIVE burned instead of being bought. **This is the biggest mainnet blocker.**
- The Token-2022 transfer-fee and freeze-authority edge cases, and Pump's mayhem mode.
- Long-running behaviour (days of cycles, RPC failover under load), and the site's launch flow signed by a real wallet.

## Genesis launch rehearsal (Dec 2026)

`apps/web/scripts/genesis-launch.ts` launches $HIVE (or reuses `HIVE_MINT`) and the coins in
`config/genesis-paired-tokens.json`, quoted in $HIVE, on devnet with a throwaway key; see runbook 4b. Rerunning with the
same `GENESIS_STATE` file creates nothing new. Results are in `docs/DEVNET-GENESIS-RUN.md`.
