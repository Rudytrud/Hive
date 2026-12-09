# Hive ($HIVE)

Independent tokens. Collective growth.

A Solana launchpad where every token is paired to $HIVE through Pump.fun's custom quote tokens,
and creator fees fund a buyback-and-burn of $HIVE and the three top-ranked paired tokens.

**Mainnet plan (Dec 2026): no program, no bot.** Creator fees go to the dev wallet (`NEXT_PUBLIC_HIVE_FEE_WALLET`, mainnet
default `73koKS…hZMw`) through Pump.fun's own fee sharing. The dev claims, buys back and burns from that wallet on
`/admin/burn` (`apps/web/lib/burn.ts`), signing in his own browser wallet. The vault program and the keeper below are
legacy and stay idle unless `NEXT_PUBLIC_HIVE_PROGRAM_ID` is set. See `docs/MAINNET-LAUNCH-RUNBOOK.md`.

**State of this repository: prelaunch build. Nothing is deployed on-chain, nothing is audited,
and no transaction has been tested against a cluster.** See `docs/RESEARCH.md` for exactly what is
verified and what is not, and `docs/SECURITY.md` for trust assumptions.

## Layout

```
apps/web            Next.js site + API routes (Vercel)
programs/hive-vault Anchor program (legacy, not deployed): treasury, cycle commitments, guarded buys, burns, timelock, pause
services/ranking    Deterministic ranking engine (buyers-volume-v1) and snapshot hashing
services/keeper     Program cycle state machine (legacy, idle without the program)
services/indexer    Curve/trade/vault-event indexer with checkpoints (VPS)
packages/shared     Integer accounting, allocation, formatting
packages/config     Environment validation, prelaunch/live readiness
packages/database   Drizzle schema, SQL migration, read queries
tests               Vitest: ranking, allocation, keeper recovery, indexer decoding, database
docs                Research findings, security notes
infrastructure      Dockerfile and compose for keeper + indexer
```

The API lives in Next route handlers (`apps/web/app/api`) instead of a separate `apps/api`,
so the site deploys as one Vercel project.

## Run it

```bash
pnpm install
pnpm test          # 30 tests
anchor build --no-idl   # then: cargo-build-sbf --manifest-path tests/programs/mock-pump/Cargo.toml
cargo test -p hive-vault # 28 on-chain tests in LiteSVM + 7 unit tests
pnpm dev           # site at http://localhost:3000, prelaunch mode by default
```

## Decisions built in

- 50% of each cycle buys and burns $HIVE; 50% is three equal slots for the top 3 paired tokens.
- Ranking: real buyers x integer sqrt of their capped net $HIVE volume.
- Coins launched through Hive send 20% of their creator fees to the treasury.
- Everything else economic is a configurable default marked UNRESOLVED in `docs/RESEARCH.md`.

## Going live (in order)

1. Launch $HIVE on Pump.fun (SOL-paired, not mayhem). Set its creator fee sharing to the vault once the program exists.
2. Devnet: `HIVE_DEVNET_RPC=... bash scripts/devnet/deploy.sh` on a Linux server (installs tools, deploys, runs one full cycle against devnet Pump). Then get a review, and deploy to mainnet with a multisig as upgrade authority.
3. Call `initialize` with the keeper, guardian, caps and the allowed buy discriminators.
4. Create the database: run `packages/database/migrations/*.sql` on Postgres.
5. Set the variables from `.env.example` in Vercel (site) and on the VPS (`/etc/hive/.env`, keeper key at `/etc/hive/keeper.json`, chmod 600).
6. `docker compose -f infrastructure/docker-compose.yml up -d` on the VPS. Keep `KEEPER_DRY_RUN=true` until rankings look right.
7. $HIVE is launched by Pip with Proxima (Pump.fun, SOL-paired); Hive launches only its paired coins (Bee, Honey; `config/genesis-paired-tokens.json`) quoted in that existing $HIVE: see runbook section 4 (`/launch/genesis`, off unless `NEXT_PUBLIC_GENESIS_UI=true`).
8. Set `NEXT_PUBLIC_PRELAUNCH_MODE=false`. The site stays in prelaunch anyway if the mint, program, treasury or RPC is missing.
