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

1. Launch $HIVE on Pump.fun from Pip's wallet (SOL-quoted). Record the mint.
2. Route its creator fees to the vault: create the fee-sharing config and set the vault PDA
   (`["sol_vault"]` of the program) as the only shareholder. `scripts/devnet-fee-sharing.ts` shows the exact
   instructions; on mainnet sign them in your wallet (or adapt the script behind a hardware signer).
### 4b. Genesis: launch $HIVE together with its paired coins (Bee, Honey)

The coins to launch with $HIVE are listed in `config/genesis-paired-tokens.json` (any number; currently **Bee / BEE** and
**Honey / HONEY**). Names and tickers are final; their images, descriptions and metadata (`apps/web/public/genesis/*`)
are **placeholders**: replace them and set real `devBuyHive` sizes before launch. Do this after sections 3 and 5, with
the site live (`NEXT_PUBLIC_PRELAUNCH_MODE` off) so each coin registers on `/api/launch/confirm`.

Two ways, same code (`apps/web/lib/genesis.ts`):

* **Admin page** `/launch/genesis` (hidden unless `NEXT_PUBLIC_GENESIS_UI=true`; turn it off again afterwards). Connect the
  launch wallet, tick "I reviewed", press the button, approve each wallet prompt. Progress is kept in the browser's
  localStorage (and downloadable); press the button again to resume.
* **Devnet rehearsal script** `apps/web/scripts/genesis-launch.ts` (refuses anything but devnet; no script signs mainnet).

Order, one transaction per step (so every step fits in 1232 bytes without a lookup table and can fail on its own):

1. $HIVE `create` (SOL-quoted), then $HIVE dev buy (`devBuySol`, in SOL), then fee sharing: creator fees 100% to the vault.
   Skipped when `NEXT_PUBLIC_HIVE_MINT` is already set (the page then launches only the paired coins).
2. Per paired coin, in config order: `create_v2` quoted in $HIVE; optional dev buy paid in $HIVE (`devBuyHive`, from the
   $HIVE the step-1 dev buy bought, so `hive.devBuySol` must be large enough: the run checks the wallet's $HIVE first and
   stops before sending anything); fee sharing (`treasuryShareBps`, default 20% vault / 80% creator wallet);
   `POST /api/launch/confirm`, which verifies the pairing on-chain before indexing. Coins that fail to register are
   found by the indexer on its own.

**Why not one transaction or a Jito bundle:** $HIVE create + dev buy already exceeds 1232 bytes (found on devnet), and
a $HIVE-quoted create + buy does too. A bundle gives all-or-nothing, but costs a tip, needs a block-engine endpoint and a
different signing flow, and an all-or-nothing launch of five or more transactions is worse than a resumable one: a failed
step would throw away a $HIVE create that already has a market. The chosen design is sequential, **idempotent and
resumable**: each mint keypair is saved before anything is sent; every step first checks the chain (mint exists, sharing
config already lists the wanted holders, a saved signature landed); a rerun finishes what is missing and never creates a
second coin or a second dev buy. Cost of the choice: for a few seconds $HIVE trades before its paired coins exist, and
anyone can buy $HIVE and launch their own paired coin in that window (the paired coins are still launched; they just are
not the first). If that matters, launch $HIVE with the dev buy and the paired coins in the same sitting, back to back.

**Empty top-3 slot.** Only two paired coins exist at genesis, so the keeper's ranking returns at most two targets. The
split is `hive_bps` 50% to $HIVE and one slot per `max_targets` (3): 16.67% each. With `empty_slot_to_hive = false`
(the devnet and recommended setting) the unused third slot **stays in the vault** and is spent in a later cycle once a
third coin qualifies (it is not lost and not burned). With `true` it is added to the $HIVE buy (66.67% to $HIVE).
`empty_slot_to_hive` is part of the timelocked params (section 5). Coins also need `RANKING_MIN_REAL_BUYERS` real buyers
and `RANKING_MIN_AGE_SLOTS` age before they are targets at all; until BEE or HONEY qualify, 100% of the ecosystem share
stays in the vault.

Decisions to make before mainnet: the real images and metadata, `hive.devBuySol`, each `devBuyHive`, `treasuryShareBps`
per coin, and **which wallet is the creator**: it signs everything above and receives the 80% creator-fee share of the
paired coins (use a dedicated launch wallet, ideally a hardware wallet, not the multisig). The creator wallet can later
change the shares of its coins' fee-sharing config, so treat it as a trusted role.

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
