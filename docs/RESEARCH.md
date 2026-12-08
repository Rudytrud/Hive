# Research findings

Researched 7 December 2026. Sources: pearpad.app (home, /verify, /governance, /treasury, one coin page),
`pump-fun/pump-public-docs`, and the IDL and types shipped in `@pump-fun/pump-sdk` 4.3.1.

## 1. Verified

**Pump.fun custom quote tokens (official docs + SDK types)**
- `create_v2` can pair a new coin with an existing pump coin ("Q") instead of SOL or USDC.
- Q must itself be paired with SOL, USDC or another listed quote. Q cannot be a mayhem coin.
- Q can be on its bonding curve or migrated. If Q's curve is complete but its pool does not exist yet, creation fails with `QuoteCurveAwaitingMigration` (6107) until `migrate_v2` runs.
- Depth is limited: a coin paired to Q cannot be used as a quote for another coin (`CurveDepthExceeded`, 6105). So Hive is exactly one level: $HIVE, then paired tokens.
- The new coin cannot be mayhem mode. A custom-pair coin can set `creator_fee_bps` at creation.
- The SDK exposes everything Hive's launch needs: `fetchPumpQuote`, `createV2Instruction`, `createV2AndBuyV2Instructions`, `createFeeSharingConfig`, `updateFeeSharesV2`, `buildDistributeCreatorFeesInstructions`.
- Program IDs: pump `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`, pump-amm `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`, pump-fees `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ`.
- `BondingCurve` layout (from the IDL): quote mint at byte 83, mayhem flag at 81, depth at 141. Hive's program, indexer and site all read these offsets.
- Paired coins trade in $HIVE: buyers need a $HIVE token account and balance.

**Pearpad (its own /verify page)**
- Program `2Fa7eYAnahRUx7bKw37ZF8QZg41gw2HtyDTANPxnx7zU`; Pear mint `HeHrPXGGCPTNws3BvqqEsYZzm8JNLohozrDwcsTp4XGy`.
- PDAs: config (`config`), SOL vault (`sol_vault`), pending config (`pending_config`).
- `commit_targets` stores a snapshot hash and ranked mints before any buy; `execute_buy` rejects other mints. It checks each child's pump curve: quote mint is the main token, depth 1, not mayhem.
- Config changes: `propose_config`, at least 24 hours, `apply_config`. Guardian or admin pause; only admin unpauses.
- Keeper cannot withdraw or change config; buys go through PumpSwap and end in a burn. No instruction transfers tokens out.
- Not audited. The site is read-only (no wallet connect, no launching).

## 2. Documented by Pearpad but not verifiable

- "Open source: `programs/flywheel-vault` and `ranking/` in the Flywheel repository." No URL is given and no public repository was found. Nothing was reused; Hive's program is an independent implementation.
- `rank(snapshot, config)` exists by name only.

## 3. Missing: Pearpad has not published these

Pearpad has run 0 cycles, its treasury holds 0 SOL and its governance page says "Config not indexed yet".

| Parameter | Pearpad | Hive decision |
|---|---|---|
| Split between main token and paired tokens | unpublished | **50% $HIVE / 50% top 3** (owner decision) |
| Ranking formula | unpublished | **real buyers x isqrt(capped net volume)** (owner decision, "unique buyers + volume") |
| Do paired-token fees fund the treasury | not stated; appears to be main token only | **Yes, 20%** of creator fees of coins launched through Hive (owner decision; an addition to Pearpad's mechanism) |
| Minimum real buyers, min buy size, per-buyer cap, min age | unpublished | 25 / 1 HIVE / 50,000 HIVE / ~1 hour. **UNRESOLVED defaults**, configurable |
| Cycle frequency, minimum vault balance, per-cycle cap | unpublished | 1 hour / 1 SOL / 5 SOL. **UNRESOLVED defaults**, configurable |
| Empty target slot | unpublished | stays in vault ("carry"). **UNRESOLVED default**, configurable |
| Split inside the ecosystem half | unpublished | three equal slots. **UNRESOLVED default** |

Nothing in this table is presented anywhere as Pearpad's original mechanics.

## 4. Unverified in this build (must be tested before mainnet)

Update (Dec 2026): the vault is now built for SBF (Anchor 0.31.1, Agave 2.2.14) and tested end to end in LiteSVM
(`programs/hive-vault/tests/vault.rs`, 7 tests): full cycle, budget caps, trade-program and instruction allowlist,
pairing checks, pause, timelock, permissionless burns, and the keeper's byte offsets. Pump is a test stand-in
(`tests/programs/mock-pump`) loaded at Pump's address; Pump's own pricing and account rules are not covered.
These tests found and fixed a real crash: `BuyHive`/`BuyTarget` overflowed the 4 KB SBF stack (accounts are now boxed).
A trial deploy to a local validator succeeded (459 KB, ~3.2 SOL rent).

Pump's IDL documents that any pump coin can be a `create_v2` quote when `Global.maxCurveDepth` > 0, and Pump is
deployed on devnet. `scripts/devnet/deploy.sh` checks that value first, then runs a full cycle against devnet Pump.
It has to run off this build environment (no RPC access here).

- **No transaction has been sent to devnet or mainnet yet.** Launch, fee sharing, fee collection, buys and burns compile against the official SDK types but have not run.
- **Devnet `maxCurveDepth`.** If devnet has it at 0, paired launches cannot be tested there; the first paired test would then be a small, explicitly approved mainnet test.
- **Transaction size.** `create_v2` with a pump-coin quote plus a first buy may exceed 1232 bytes. The site detects this and stops with a clear message; an address lookup table would then be needed (as in Hatchery).
- **Fee share to a PDA.** The 20% goes to the vault PDA as a pump fee-sharing shareholder, paid in $HIVE to its token account. Whether pump accepts an off-curve shareholder is unverified. Fallback: a keeper-owned wallet that forwards to the vault.
- **Vault program CPI.** `buy_hive` / `buy_target` forward a Pump buy with the vault PDA as signer. The guard logic is tested in LiteSVM; the real Pump account list, compute budget and transaction size of the wrapped call are verified only by the devnet run.
- **PumpSwap leg.** Buys are implemented for coins on their bonding curve only. After $HIVE or a target migrates, buys need the pump-amm path (and wSOL wrapping for $HIVE). The program supports it (`wrap_sol`, both program IDs allowed); the keeper client does not yet.
- **Indexer discovery of coins launched outside Hive.** The curve account does not store its mint, so external coins must be found from `create_v2` transactions. Not implemented; coins launched through Hive are indexed at confirmation.
- **Trades after migration** are not indexed yet (the indexer watches the curve account).

## 5. Dependencies

- $HIVE launched on Pump.fun, SOL-paired, not mayhem (owner action).
- Helius or other RPC with `getProgramAccounts` on the pump program.
- Postgres (Supabase), Pinata JWT for metadata, a VPS for keeper and indexer.
- Anchor 0.31.1 + Solana toolchain to build and deploy `hive-vault`; a multisig (Squads) for admin and upgrade authority.
- An independent security review before the vault holds meaningful funds.

## 6. Technical limits

- One pairing level only (Pump rule).
- A coin's creator controls its fee-sharing config after launch, so the 20% share cannot be locked by Hive.
- Slippage bounds are supplied by the keeper; there is no on-chain price oracle. Loss from a bad keeper is bounded by the per-cycle cap, and it cannot withdraw.
- Ranking uses an off-chain index; the committed snapshot makes it reproducible after the fact.
