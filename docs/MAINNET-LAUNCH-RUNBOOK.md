# Mainnet launch runbook

Everything below was exercised on devnet (program `BsnfitS7oiXwc4nxgQcJLX47LDAhBy2RKA9cPkjtZrtn`, see
[DEVNET-FUNCTIONAL-RUN.md](DEVNET-FUNCTIONAL-RUN.md)). Mainnet uses real money: do the pre-audit checklist first,
and do every signing step yourself. No script in this repo signs mainnet transactions; `services/keeper/scripts/devnet*.ts`
refuse any cluster but devnet on purpose.

## 0. Pre-audit checklist (do not deploy before every box is ticked)

- [ ] External audit of `programs/hive-vault` at the exact commit you will deploy, plus the keeper's transaction
      builders (`services/keeper/src/chain.ts`). Give auditors docs/SECURITY-REVIEW-2026-12.md and this file.
- [ ] Accepted residual risk **M2 (price reference)**: the median the program checks at `commit_targets` comes from
      keeper-recorded samples of the same pool it buys from (`record_price`). A compromised keeper still chooses
      *when* to sample. Caps bound the damage (`max_spend_per_cycle`, `max_impact_bps`, `max_price_move_bps`,
      minimum liquidity), but there is no independent oracle. Decide with the auditor whether that is acceptable
      or whether to add a second reference (e.g. Pyth for SOL legs) first.
- [ ] `cargo test` (LiteSVM, sBPF v0 via `scripts/build-sbf.sh`) and `pnpm test` / `pnpm typecheck` green on the
      release commit. CI runs both.
- [ ] Pump / PumpSwap IDLs re-pinned against mainnet on launch week (Pump ships upgrades; offsets used by the keeper:
      `POOL_CASHBACK_OFFSET = 244`, buyback fee recipients from PumpSwap's global config).
- [ ] Parameters reviewed (section 5), especially `sample_window <= min_cycle_interval` so a cycle's own buys age out
      of the median before the next commit (otherwise `PriceMoved` until they do).
- [ ] Hosting chosen for keeper + indexer (section 8) and alerting (`ALERT_WEBHOOK_URL`) tested.
- [ ] Incident plan: who holds the guardian key (pause), who can sign admin multisig proposals, how fast.

## 1. Keys and multisig

| Role | What it can do | Recommended holder |
| --- | --- | --- |
| Upgrade authority | Replace the program | Squads multisig (2-of-3 or 3-of-5), hardware wallets |
| Admin (`Config.admin`) | `propose_config` (24h+ timelock), `apply_config`, `transfer_admin` (two-step) | Same multisig |
| Guardian | `set_paused` only | A separate hardware wallet that can act fast |
| Keeper | Run capped cycles: `record_price`, `commit_targets`, buys, burns, finalize/abandon. Cannot withdraw. | Hot key on the keeper host, funded with ~0.2 SOL for fees only |
| HIVE creator | Sets Pump fee sharing for $HIVE | Pip's launch wallet, then irrelevant |

`initialize` must be signed by the program's upgrade authority. Order: deploy with a deployer key -> initialize
(admin = multisig) -> `solana program set-upgrade-authority <PROGRAM> --new-upgrade-authority <SQUADS_VAULT>`.
Never put the upgrade-authority or admin key on a server.

## 2. Build the release artifact (sBPF v3)

```bash
# Agave 4.x toolchain (2.2 cannot produce a v3 ELF that clusters accept)
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
bash scripts/build-release-v3.sh          # -> target/deploy/hive_vault.so, checks ELF flag 0x3
sha256sum target/deploy/hive_vault.so      # record it; auditors and verifiers compare this
```

`declare_id!` must equal the mainnet program address before building (generate the program keypair offline,
`solana-keygen grind` if you want a vanity id). For a verifiable build use `solana-verify build` on the same commit.

## 3. Deploy

```bash
solana config set -u mainnet-beta          # your own paid RPC
solana program deploy target/deploy/hive_vault.so \
  --program-id program-keypair.json --max-len 600000 \
  --with-compute-unit-price 50000 --use-rpc
```

Rent for the 600 kB max-len program data was 1.545 SOL on devnet; check `solana rent 600045` against mainnet
before deploying and fund the deployer with that plus ~0.5 SOL. Use the Agave 4.x CLI for the deploy as well; older CLIs reject v3 ELFs. If a buffer is left
behind after a failed deploy, `solana program close <BUFFER>` returns the rent.

## 4. $HIVE

1. Launch $HIVE on Pump.fun from Pip's wallet (SOL-quoted). Record the mint. (To launch $HIVE and its paired coins together, use section 4b instead of steps 1-2.)
2. Route its creator fees to the vault: create the fee-sharing config and set the vault PDA
   (`["sol_vault"]` of the program) as the only shareholder. `scripts/devnet-fee-sharing.ts` shows the exact
   instructions; on mainnet sign them in your wallet (or adapt the script behind a hardware signer).
### 4b. Genesis: launch $HIVE together with its paired coins (Bee, Honey)

The coins to launch with $HIVE are listed in `config/genesis-paired-tokens.json` (any number; currently **Bee / BEE** and
**Honey / HONEY**). Names and tickers are final; their images, descriptions and metadata (`apps/web/public/genesis/*`)
are **placeholders**. The run **refuses to start on mainnet while any `placeholder` / `placeholderMetadata` flag is
true**: replace the metadata, remove the flags, and set real dev-buy sizes first. Review the config in the PR.

**Order matters.** `initialize` (section 5) needs the $HIVE mint to exist, and the live site needs `NEXT_PUBLIC_HIVE_MINT`.
So for a fresh launch genesis runs right after the deploy (section 3), *before* initialize, with the site still in prelaunch:

1. Deploy the program (section 3). The vault PDA (`["sol_vault"]`) already has an address; set `NEXT_PUBLIC_HIVE_PROGRAM_ID`
   and `NEXT_PUBLIC_TREASURY_PDA` (the page checks the second is the first's vault PDA) and `NEXT_PUBLIC_GENESIS_UI=true`.
   Leave `NEXT_PUBLIC_HIVE_MINT` unset and prelaunch on.
2. Open `/launch/genesis`, connect the **creator wallet**, check the plan, tick "I reviewed", press the button, approve the
   wallet prompts. **Stopping point:** when it finishes, write down the $HIVE mint and the three/four mint addresses.
3. Set `NEXT_PUBLIC_HIVE_MINT`, run `initialize` (section 5), do section 6 onward, turn prelaunch off. The indexer finds
   BEE and HONEY by itself (it discovers every $HIVE-quoted curve). Set `NEXT_PUBLIC_GENESIS_UI=false` again.

If $HIVE already exists (launched earlier, `NEXT_PUBLIC_HIVE_MINT` set), the page launches only the paired coins. It first
checks that $HIVE's creator fees go 100% to the vault and stops otherwise (do section 4 step 2 first); each paired coin
is then also registered through `/api/launch/confirm`. The page is not access-controlled: anyone who can open it can only
spend their own wallet, but keep the flag off except on launch day.

Transactions, one per step (each fits in 1232 bytes without a lookup table and can fail on its own):

1. $HIVE `create` (SOL-quoted), $HIVE dev buy (`hive.devBuySol`, in SOL), fee sharing: creator fees 100% to the vault.
2. Per paired coin, in config order: `create_v2` quoted in $HIVE; optional dev buy paid in $HIVE (`devBuyHive`); fee sharing
   (`treasuryShareBps`, default 20% vault / 80% creator wallet); registration.

**$HIVE budget for the paired dev buys.** The paired dev buys spend $HIVE that the creator wallet got from the $HIVE dev
buy in step 1. The funding check runs *after* the $HIVE steps (a fresh $HIVE cannot be checked before it exists) and stops
before the first paired coin if the wallet is short: top the wallet up with $HIVE, or lower `devBuyHive`, and rerun. Size
`hive.devBuySol` in the config up front to cover the sum of `devBuyHive` plus 5% slippage. Both dev buys use 5% slippage.

**Why not one transaction or a Jito bundle:** $HIVE create + dev buy already exceeds 1232 bytes (found on devnet), and a
$HIVE-quoted create + buy does too. A bundle gives all-or-nothing but needs a tip, a block-engine endpoint and a different
signing flow, and a failed bundle would discard a $HIVE create that already has a market. The chosen design is sequential
and **idempotent and resumable**:

* each mint keypair is journaled before anything is signed; the mint key is deleted from the journal once its create is
  confirmed (so the downloadable record has no keys);
* every transaction's signature is journaled *after signing and before broadcasting*, so a lost RPC response or a closed
  tab cannot lead to a second spend: on resume the saved signature is looked up first, and a transaction is only rebuilt when
  it was never seen and its blockhash has expired at **finalized** commitment;
* a create counts as done only when the Pump bonding curve exists; fee sharing counts as done only when the live config
  matches the wanted `(address, bps)` pairs exactly; on any mismatch the run stops and tells you (it never "repairs");
* the run refuses a resume if the config's name or metadata for a journaled coin changed, if the journal is for another
  wallet or cluster, or if the RPC's genesis hash is not the cluster you chose (the page derives it from
  `NEXT_PUBLIC_SOLANA_NETWORK`; the script is devnet-only).

Operational limits: one operator, one tab, same browser and origin for the whole launch (the journal is browser
localStorage; clearing site data mid-launch loses the pending mint keys: a coin whose create already landed is still
recognised on-chain, but then the signature record is lost and registration is left to the indexer). For a $HIVE-only
interruption before the create lands, simply rerun. Cost of the sequential design: for a few seconds $HIVE trades before its
paired coins exist, and anyone can launch their own $HIVE-paired coin in that window.

**Empty top-3 slot.** Only two paired coins exist at genesis. The vault splits each cycle over `max_targets` (3) slots:
`hive_bps` (50%) to $HIVE and an equal slot per target, 16.67% each, of the SOL budget (the vault's balance above rent,
capped at `max_spend_per_cycle`) and likewise of any $HIVE the vault holds. The split is computed from the number of
*committed* targets (what the keeper ranked and committed that cycle), and the ranking only counts coins that have enough
real buyers and age (`RANKING_MIN_REAL_BUYERS`, `RANKING_MIN_AGE_SLOTS`). With two committed targets:

* `empty_slot_to_hive = false` (devnet and suggested): $HIVE gets 50%, BEE 16.67%, HONEY 16.67%, and the third slot's 16.67%
  is simply not spent that cycle; it stays in the vault balance. It is not earmarked: the next cycle takes a fresh split of
  whatever the vault holds (still capped), so it is spent over time, not held for a future third coin. Integer rounding dust
  always goes to the $HIVE leg.
* `true`: that slot is added to the $HIVE leg (66.67% to $HIVE), including the matching share of vault-held $HIVE to burn.
* With zero qualifying coins, `false` leaves the whole ecosystem 50% in the vault, `true` sends everything to $HIVE.

This is a timelocked param (section 5). Decide it before initialize.

Decisions to make before mainnet: the real images and metadata, `hive.devBuySol`, each `devBuyHive`, `treasuryShareBps`
per coin, `empty_slot_to_hive`, and **which wallet is the creator**: it signs everything above and receives the 80%
creator-fee share of the paired coins (use a dedicated launch wallet, ideally hardware; it can later edit its coins' fee
shares, so treat it as a trusted role).

3. For coins launched through the site, the launch flow itself sets 80/20 fee sharing (creator / vault) and now
   creates the creator vault's $HIVE account first (needed for fresh coins, found on devnet).

## 5. Initialize (admin = multisig)

Parameters used on devnet are in `services/keeper/scripts/devnet.ts`. Suggested mainnet starting point for a small,
capped first phase:

| Param | Devnet | Mainnet start |
| --- | --- | --- |
| `hive_bps` | 5000 | 5000 |
| `max_targets` | 3 | 3 |
| `max_spend_per_cycle` | 0.2 SOL | **0.25 SOL** (raise later by timelocked proposal) |
| `min_vault_lamports` | 0.01 SOL | 0.1 SOL |
| `min_cycle_interval` | 60 s | 3600 s |
| `timelock_seconds` | 86400 | 86400 or more |
| `cycle_timeout` | see devnet.ts | 1800 s |
| `pumpswap_enabled` | true | true |
| `max_slippage_bps` | 300 | 300 |
| `max_price_move_bps` | 2000 | 1000 |
| `sample_spacing` / `min_samples` / `sample_window` | 20 s / 3 / 600 s | 60 s / 5 / 1800 s (`window <= min_cycle_interval`) |
| `min_sol_liquidity` | 0.1 SOL | 20 SOL |
| `min_hive_liquidity` | 1 HIVE | set from $HIVE's price at launch (~20 SOL worth) |
| `max_impact_bps` | 2500 | 300 |
| `keeper` / `guardian` | deployer | keeper hot key / guardian hardware key |

Every later change goes through `propose_config` -> wait `timelock_seconds` -> `apply_config`. A wrong
`min_sol_liquidity` cannot be fixed quickly (devnet program CM18… had to be redeployed for this reason): double-check
against the real pool sizes before initializing.

## 6. Address lookup table

Buy transactions forward 17-27 venue accounts and need a lookup table. Create one owned by the admin or keeper key,
extend it with the static accounts the keeper uses (program, vault PDAs, $HIVE mint and pool, Pump/PumpSwap globals,
fee configs, event authorities, token programs) -- `devnet.ts` step 2c lists them -- and set `KEEPER_LOOKUP_TABLE`.
Freeze it (`solana address-lookup-table freeze`) once it is complete.

## 7. First small capped cycle

1. Send 0.3 SOL to the vault PDA (or wait for fees).
2. Start the keeper with `KEEPER_DRY_RUN=true` and watch one pass: ranking, samples recorded, planned spend.
3. Switch `KEEPER_DRY_RUN=false`. Watch the first cycle on the explorer: `commit_targets`, `buy_hive`, `buy_target`,
   `burn_*`, `finalize_cycle`. Compare spent SOL to `max_spend_per_cycle`.
4. Check the site's Treasury and Activity pages show the cycle (indexer running).
5. Only then raise caps, by timelocked proposal.

If anything looks wrong: guardian `set_paused(true)`. An open cycle can be abandoned after `cycle_timeout`
(`abandon_cycle`, outcome 2); the keeper reconciles abandoned cycles automatically.

## 8. Hosting

* **Web**: Vercel (this project). Production env vars below.
* **Database**: Postgres (Supabase). Run `packages/database/migrations/*.sql` in order. Use a dedicated role that
  owns the `hive` schema only; revoke `anon`/`authenticated`. Devnet currently lives in schema `hive` of the
  Supabase project "hatchery" (free plan allows two projects); give mainnet its own project.
* **Keeper + indexer**, one of:
  - a small VPS running `pnpm --filter @hive/keeper start` and `pnpm --filter @hive/indexer start` under systemd
    (recommended for mainnet: the keeper key never leaves that box), or
  - the deployment's `/api/cron/keeper` and `/api/cron/indexer` routes (Bearer `CRON_SECRET`) triggered by
    `infrastructure/cron-worker` (Cloudflare free plan) or Vercel Cron (per-minute crons need Vercel Pro).
    This keeps `KEEPER_SECRET_KEY` in Vercel env: acceptable only because the keeper cannot withdraw; keep its SOL
    balance small.

## 9. Production env vars (set only when going live)

| Var | Value |
| --- | --- |
| `NEXT_PUBLIC_SOLANA_NETWORK` | `mainnet-beta` |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | public-safe RPC (domain-restricted key) |
| `SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URLS` | server RPCs (Helius) |
| `NEXT_PUBLIC_HIVE_PROGRAM_ID`, `NEXT_PUBLIC_HIVE_MINT`, `NEXT_PUBLIC_TREASURY_PDA` | from steps 3-5 |
| `NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS` | 2000 |
| `DATABASE_URL` | pooled URL (port 6543) of the dedicated role |
| `METADATA_STORAGE`, `PINATA_JWT` | `pinata` + JWT (IPFS; `database` is for devnet/previews) |
| `KEEPER_LOOKUP_TABLE`, `KEEPER_SECRET_KEY` or `KEEPER_KEYPAIR_PATH`, `KEEPER_DRY_RUN` | keeper |
| `CRON_SECRET` | if using the cron routes |
| `ALERT_WEBHOOK_URL` | alerts |
| `CYCLE_*`, `MAX_SLIPPAGE_BPS` | match on-chain params |
| `RANKING_MIN_REAL_BUYERS`, `RANKING_MIN_AGE_SLOTS` | leave unset (defaults); the devnet overrides are for testing |

## 10. Prelaunch off

Last step, after the first capped cycle succeeded: set `NEXT_PUBLIC_PRELAUNCH_MODE=false` for Production and
redeploy. Until then the site stays in prelaunch (launching disabled, no live data).
