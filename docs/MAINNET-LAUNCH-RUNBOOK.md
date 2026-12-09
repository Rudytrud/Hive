# Mainnet launch runbook

## Current plan (Dec 9 2026, Pip's decision): no program, no bot, fees to the dev wallet, burns by hand

Hive launches **without its own Solana program** and **without a keeper bot holding a key**. Everything Hive does on-chain
goes through Pump.fun's own programs:

* **Fees go to the dev wallet** `73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw` (`NEXT_PUBLIC_HIVE_FEE_WALLET`; on mainnet-beta
  that address is also the default when the variable is unset). It is also $HIVE's creator and the genesis launch wallet.
* **Fee sharing still gets set**, each with one shareholder, the dev wallet, at 100%: $HIVE in genesis approval 1, BEE and HONEY in
  approval 2 (`pairedShareholders` turns "80% creator / 20% fee wallet" into one 100% entry when they are the same
  wallet). The fees would reach 73ko without it, but then every SOL-quoted coin 73ko ever created would share one
  creator vault, and $HIVE's fees could not be told apart. With a sharing config, each coin's fees are distributed per mint,
  so the burn page can count exactly 100% of $HIVE's and 20% of BEE/HONEY's. Coins launched on the site keep their
  80% creator / 20% fee-wallet split.
* **Buyback and burn is done by Pip** on **`/admin/burn`** (not linked anywhere, `noindex`), signed in his own browser
  wallet. The page refuses any wallet other than the fee wallet. Section "Burn page" below.
* The vault program (`programs/hive-vault`), the keeper (`services/keeper`) and the `/api/cron/keeper` route stay in the repo
  as legacy. They stay idle unless `NEXT_PUBLIC_HIVE_PROGRAM_ID` is set. **Sections 0-3 and 5-7 below apply only if the
  program is ever deployed; skip them for this launch.**

### Launch day (current plan)

1. **Before:** the site is deployed with prelaunch on, and `https://hivelaunch.fun/genesis/{bee,honey}.{json,png}` load (Pump
   reads the metadata URI at create time). Nothing to deploy on-chain.
2. **Pip launches $HIVE on Proxima** from `73koKS…hZMw` with the settings in 4b, then sends the mint (CA).
3. **The assistant tells Pip, then sets Vercel Production env** (Pip does not need to touch Vercel):
   `NEXT_PUBLIC_HIVE_MINT=<CA>`, `NEXT_PUBLIC_HIVE_FEE_WALLET=73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw` (explicit, though it is
   also the mainnet default), `NEXT_PUBLIC_GENESIS_UI=true`, then redeploys.
4. **Pip runs genesis on `/launch/genesis`** with `73koKS…hZMw`: **Check $HIVE**, then **two approvals**:
   * approval 1 (3 transactions): $HIVE fee sharing -> 100% to 73ko (`965 B`), create BEE, create HONEY;
   * approval 2 (4 transactions): BEE dev buy (0.5 SOL -> $HIVE -> BEE), BEE fee sharing (100% to 73ko, `1,008 B`), HONEY
     dev buy, HONEY fee sharing.
   Write down the BEE and HONEY mints. The checks are unchanged: $HIVE mint check (live Pump coin, SOL-quoted, not Mayhem or
   Cashback, no freeze authority), the SOL balance preflight, the fee-share status check, the idempotent rerun, and the
   two-approval flow.
5. **Then:** set `NEXT_PUBLIC_GENESIS_UI=false` and `NEXT_PUBLIC_PRELAUNCH_MODE=false` (Production), redeploy. The indexer finds
   BEE and HONEY by itself (every curve quoted in $HIVE).
6. **Burns:** Pip opens `/admin/burn` whenever he wants to buy back and burn (say daily, or after volume). There is no bot to
   start.

### Burn page (`/admin/burn`)

1. **Check** (read-only): for $HIVE and every indexed coin quoted in $HIVE (plus BEE/HONEY from this browser's genesis
   record), it simulates Pump's creator-fee distribution and shows what each would pay 73ko now; shows 73ko's SOL and
   $HIVE; and shows the top 3 with each coin's real buyers, score and why the others are out.
2. **Suggested budget** = 100% of $HIVE's creator fees (SOL) + 20% of each launchpad coin's creator fees (paid in $HIVE; for
   BEE/HONEY 73ko receives 100%, so 20% of that; for a site launch 73ko receives only the 20%, so all of it). Editable,
   together with a SOL reserve (default 0.05 SOL, never spent) and max slippage (default 1%).
3. **Claim**: 1 approval, only if something is owed (all distributions packed, 1 transaction on devnet for 3 coins, 1,183 B).
4. **Buy and burn**: 1 approval for all transactions. Split: 50% buys and burns $HIVE; 50% buys and burns the top 3 (3 coins:
   16.67% each; 2: 25% each; 1: 50%; 0: that half is not spent). Rounding dust goes to $HIVE. The same split applies to the SOL amount and to the
   $HIVE amount. Transactions: `SOL -> $HIVE + burn` together with the burn of the $HIVE half (997 B), then per coin
   `$HIVE -> coin + burn` (964 B) and `SOL -> $HIVE -> coin + burn` (one Pump multi-hop, 1,114 B). With 2 coins that is 5
   transactions, 3 coins 7, 0 coins 1. Each is self-contained, so the wallet can simulate all of them before any lands; each
   later buy's minimum out allows for the earlier buys in the batch on the same market.
5. **Burn slippage leftovers** (optional, 1 small approval): swaps are exact-in, so each transaction burns the swap's
   guaranteed minimum. What it got above that (about the slippage %, read from the landed transactions) is burned here.

So a normal burn is **2 approvals** (claim, then buy and burn), plus 1 optional approval for leftovers.

**How the top 3 is chosen** (`services/ranking`, `buyers-volume-v1`, unchanged): over the indexer's last ~216,000 slots (about
24 hours) of trades, a *real buyer* is a wallet other than the coin's creator and other than the fee wallet, whose net $HIVE
buys (buys minus sells) reach 1 $HIVE. Volume = sum of real buyers' net buys, capped at 50,000 $HIVE per buyer. Score =
real buyers x integer sqrt(volume). Eligible: quoted directly in $HIVE, not Mayhem, not blocklisted, at least 9,000 slots (about 1
hour) old, at least 25 real buyers. Ties go to the older coin, then the lower mint. Top 3 by score; the page skips a coin that
cannot be bought right now (no route, for example a cashback pool) and takes the next. Without the index (`DATABASE_URL`)
no coin qualifies and the top-3 half is not spent.

**Launch-day SOL for 73ko (current plan):**

| Item | SOL |
| --- | --- |
| Proxima $HIVE create (rent + fees, excluding Pip's own dev buy) | ≈ 0.02 |
| Genesis: 2 x 0.5 SOL dev buys | 1.00 |
| Genesis: rent + fees (2 coins, 3 fee-sharing configs, priority fees) | ≈ 0.02-0.03 (0.020 measured on devnet; the preflight asks for 1.09 in total) |
| First fee claim of $HIVE (one-time: Pump's minimum distributable fee, 329,600 lamports on devnet) | ≈ 0.0004 |
| Burn-page transaction fees and token accounts (first burn creates BEE/HONEY accounts) | ≈ 0.01 |
| **Total** | **≈ 1.06 SOL, have 1.2 SOL** (plus Pip's $HIVE dev buy) |

No program deploy (previously ≈ 3.06 SOL net, 6 SOL float), no keeper key, no vault seed.

**Not tested on devnet** (cannot be): graduated $HIVE or coins (PumpSwap pools; the route code is the same Pump multi-hop
and resolves the pool, but no devnet pool was exercised), real mainnet volume, mainnet priority-fee behaviour, and the
browser-wallet UI itself (the transactions were tested with the same library and a throwaway keypair:
`apps/web/scripts/devnet-burn.ts`).

---

## Legacy: launching with the vault program (not the current plan)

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

`initialize` must be signed by the program's upgrade authority, and that signer becomes `Config.admin`. Order: deploy with a
deployer key -> initialize (admin = deployer) -> `transfer_admin` / `accept_admin` to the multisig ->
`solana program set-upgrade-authority <PROGRAM> --new-upgrade-authority <SQUADS_VAULT>` (section 2).
Never put the upgrade-authority or admin key on a server.

## 2-3. Mainnet deploy (exact commands; nothing here has been run on mainnet)

Numbers measured Dec 9 2026 (rent read from mainnet `getMinimumBalanceForRentExemption`: 5,080 lamports per byte incl.
the 128-byte account overhead):

| Item | Value |
| --- | --- |
| Release artifact (sBPF v3, Agave 4.5 `cargo-build-sbf --arch v3`) | **526,648 bytes** (`target/deploy/hive_vault.so`; with the placeholder `declare_id`, the mainnet id does not change the size) |
| `--max-len` | **600,000** (14% headroom for upgrades; `solana program extend` can add more later) |
| ProgramData rent (600,045 bytes) | **3.0489 SOL** (stays locked while the program exists; returned only by `solana program close`) |
| Program account rent (36 bytes) | 0.0008 SOL |
| Deploy buffer rent (526,685 bytes), temporary | 2.6762 SOL, returned to the deployer when the deploy finalizes |
| Transaction fees (~530 buffer writes + deploy, 50,000 µlamports/CU priority) | < 0.01 SOL |
| **Deployer balance needed** | **≥ 3.1 SOL; fund 6 SOL** (covers the buffer and ProgramData being funded at the same time if a deploy is retried; the unused ~2.9 SOL stays in the deployer) |
| **Net cost of the deploy** | **≈ 3.06 SOL** |
| `initialize` (Config account ~600 bytes) | ≈ 0.004 SOL |
| Address lookup table (section 6) | ≈ 0.003-0.01 SOL |
| Keeper hot key | 0.2 SOL (fees only) |

**Program id.** No mainnet program keypair exists yet (`keys/program*.json` on the build box are devnet ids: `AprRNG…`,
`CM18…`, `Bsnfit…`; do not reuse them). Generate the mainnet one **offline on Pip's machine**, never on a server:

```bash
# 0. Toolchain: Agave 4.x (2.2 cannot produce a v3 ELF that clusters accept)
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
solana --version                                   # 4.x

# 1. Keys, offline, on Pip's machine
mkdir -p ~/hive-mainnet && cd ~/hive-mainnet
solana-keygen new -o deployer.json                 # dedicated deploy key; becomes upgrade authority until handed to Squads
solana-keygen grind --starts-with Hive:1           # optional vanity id; or: solana-keygen new -o program-keypair.json
mv Hive*.json program-keypair.json
solana-keygen pubkey program-keypair.json          # = <PROGRAM_ID>

# 2. Build the release artifact with the mainnet id
cd <repo at the audited commit>
sed -i 's/declare_id!("[^"]*")/declare_id!("<PROGRAM_ID>")/' programs/hive-vault/src/lib.rs
bash scripts/build-release-v3.sh                   # -> target/deploy/hive_vault.so, checks ELF flag 0x3
sha256sum target/deploy/hive_vault.so              # record it; auditors and solana-verify compare this
# (verifiable build: solana-verify build on the same commit)

# 3. Fund and deploy
solana config set -u <your paid mainnet RPC> -k ~/hive-mainnet/deployer.json
solana balance                                     # >= 3.1 SOL, 6 SOL recommended
solana program deploy target/deploy/hive_vault.so \
  --program-id ~/hive-mainnet/program-keypair.json --max-len 600000 \
  --with-compute-unit-price 50000 --use-rpc
solana program show <PROGRAM_ID>                   # Authority = deployer, Data Length = 600000
# a failed deploy leaves a buffer: solana program show --buffers; solana program close <BUFFER> returns its rent
```

**Initialize** (signed by the upgrade authority, i.e. the deployer; the program refuses anyone else, so it cannot be
front-run). Parameters: section 5. `reserved` (the old `empty_slot_to_hive` byte) must be 0. Encoding: the same as
`services/keeper/scripts/devnet.ts` step 3 with the mainnet values. **Open item:** the repo has no mainnet signing script by
policy; pick one: (a) a one-off initialize script that only builds the transaction and is signed by `deployer.json` on
Pip's machine, or (b) do the deploy with the Squads CLI so initialize is a Squads transaction from the start.

```bash
# 4. After initialize (Config.admin = deployer):
#    transfer_admin(<SQUADS_VAULT>) signed by the deployer, then accept_admin signed by the Squads vault (two-step).
# 5. Hand the upgrade authority to the multisig, last:
solana program set-upgrade-authority <PROGRAM_ID> --new-upgrade-authority <SQUADS_VAULT> --skip-new-upgrade-authority-signer-check
solana program show <PROGRAM_ID>                   # Authority = <SQUADS_VAULT>
```

**Who should hold the upgrade authority:** a Squads multisig vault, 2-of-3, all hardware wallets: Pip's main hardware wallet,
a second hardware wallet Pip keeps elsewhere as backup, and one trusted co-signer. Not `73koKS…hZMw` alone (a single hot or
browser wallet that also launches coins), not the deployer key after step 5, and not the keeper or guardian. The same
multisig should be `Config.admin`. Consider Squads' time lock for upgrades so holders see a pending upgrade before it
executes, and making the program immutable (`--final`) only after the audit and a stable period, since that also removes
the ability to fix bugs.

**What Pip's wallet (`73koKS…hZMw`) must do:** fund the deployer (~6 SOL, ~2.9 SOL comes back), launch $HIVE on Proxima,
and sign the two genesis approvals (1.09 SOL in the wallet: 2 x 0.5 SOL dev buys, ~0.02-0.03 SOL rent and fees). It does not sign the deploy,
`initialize` or anything on the vault program. Pip's hardware wallets sign as Squads members.

**Launch-day SOL budget** (excluding Pip's own $HIVE dev buy on Proxima):

| Item | SOL |
| --- | --- |
| Program deploy, net | 3.06 |
| Temporary float in the deployer (comes back) | +2.9 (fund 6 total) |
| `initialize` + lookup table | 0.01-0.02 |
| Keeper hot key | 0.2 |
| Genesis: 2 x 0.5 SOL dev buys | 1.00 |
| Genesis: rent + fees (2 coins, $HIVE fee sharing, priority fees) | ≈ 0.02-0.03 (0.020 measured on devnet; preflight asks for 0.09 headroom) |
| Proxima $HIVE create (rent + fees, excluding its dev buy) | ≈ 0.02 |
| **Total spent** | **≈ 4.3 SOL** |
| **Have on hand** (incl. the deploy float and a margin) | **≈ 7.5 SOL**, or ≈ 4.6 SOL if the deployer is funded with just 3.2 |

Optional: seed the vault with 0.3 SOL for the first capped cycle (section 7).

## 4. $HIVE (launched by Pip with Proxima) and the genesis paired coins

**$HIVE is not launched by Hive.** Pip launches it himself with Proxima on Pump.fun, paired with SOL, as a normal Pump.fun
bonding-curve coin created by his own wallet. Hive then launches only the paired coins (**Bee / BEE** and **Honey / HONEY**,
`config/genesis-paired-tokens.json`) quoted in that existing $HIVE. Nothing in this repo creates, buys or fee-shares $HIVE
by default; the only $HIVE-related signing it can do is the two opt-in things named below.

### 4a. Wallets (mainnet, public addresses)

| Role | Wallet | Config field |
| --- | --- | --- |
| $HIVE creator (launches via Proxima, sets $HIVE fee sharing) | `73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw` | `hive.creator["mainnet-beta"]` |
| BEE / HONEY launch wallet: signs their create, dev buy and fee sharing, receives their 80% creator-fee share | `73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw` (the same wallet, Pip's decision) | `launchWallet["mainnet-beta"]` |

They are separate config fields, so either can change without touching the other. On mainnet the genesis run **refuses to
start unless the connected wallet is `launchWallet["mainnet-beta"]`**, and the fee-share check reports whether the wallet that
controls $HIVE's fee sharing is `hive.creator`. Devnet has no such fields: tests use throwaway keys, and nothing in this repo
ever loads or signs with `73koKS...hZMw` (it is only compared against). The paired coins' 80% creator share goes to whichever
wallet signs genesis, which on mainnet can only be the launch wallet. **Fee shares are permanent:** on devnet, Pump revoked the
sharing admin as part of the fee-share update for $HIVE (100% vault) and for BEE/HONEY (80/20), so nobody, including the launch
wallet, can change them afterwards. Use a hardware wallet anyway: it holds the dev-bought BEE/HONEY.

A bot-wallet launch (a launcher key on this box creating BEE/HONEY, then handing fees and tokens to Pip) was considered and
dropped: Pip launches from his own wallet, so the coins show his wallet as creator.

### 4b. Proxima settings for $HIVE

Launch $HIVE with these settings. Anything not listed can be whatever Pip likes.

| Proxima setting | Value | Why |
| --- | --- | --- |
| Pair / quote | **SOL** (a normal Pump.fun bonding-curve coin) | Hive's paired coins are quoted in $HIVE; $HIVE itself must be SOL-quoted. |
| Creator wallet | `73koKS...hZMw` | It receives the fees and is the only wallet that can set $HIVE's fee sharing. |
| **Mayhem Mode** | **OFF** | Pump rejects a Mayhem coin as a quote token, so BEE/HONEY could not be created (genesis refuses it). |
| **Trader Cashback** | **OFF** | Cashback pools only trade through the Pump v1 route the vault does not use. After graduation the keeper could not buy $HIVE (`canBuyHive` is false): the flywheel stops. Genesis refuses it. |
| **Tokenized Agent** | **OFF** | Per Pip: it would fight the vault/keeper design (it takes over how creator fees are handled). Keep it off so Step 4 is the only thing that sets $HIVE fees. |
| Token extensions / freeze authority | none (Pump's default) | `initialize` refuses a mint with a freeze authority, PermanentDelegate, TransferHook, TransferFeeConfig, NonTransferable or DefaultAccountState. |
| Creator fee sharing at launch | leave as default (creator receives fees); do **not** configure sharing in Proxima | The genesis page sets it in its first approval (100% to the fee wallet, 73ko), on Pump's own program. |
| Dev buy | Pip's choice. Genesis does not need any $HIVE in the wallet: BEE and HONEY's dev buys are paid in SOL (0.5 SOL each, routed SOL -> $HIVE -> coin). | |

Read-only guard: genesis checks all of these before signing anything. It fails with the reason (no curve on this cluster, not
SOL-quoted, Mayhem, Cashback, freeze authority or bad extension, or Pump would not accept the coin as a quote token).

### 4c. Launch order (LEGACY, program path: for the current plan see "Launch day" at the top)

1. **Deploy the program** (section 2). The vault PDA (`["sol_vault"]` of the program id) has an address
   from now on. Set `NEXT_PUBLIC_HIVE_PROGRAM_ID` and `NEXT_PUBLIC_TREASURY_PDA` (the genesis page checks the second is the
   first's vault PDA). Keep prelaunch on. Make sure `https://hivelaunch.fun/genesis/bee.json`, `honey.json`, `bee.png` and
   `honey.png` load: Pump reads the metadata URI at create time.
2. **Pip launches $HIVE on Proxima** (settings above, from `73koKS...hZMw`). Record the mint.
3. **`initialize`** with that mint, as the upgrade authority (sections 2 and 5). Genesis does not need it, but
   `initialize` validates the mint (no freeze authority, no unsafe extensions) and fails fast, *before* any coin is quoted in
   a $HIVE the vault would refuse. Then set `NEXT_PUBLIC_HIVE_MINT` (also prefills the genesis page) and `NEXT_PUBLIC_GENESIS_UI=true`.
4. **Genesis on `/launch/genesis`**, wallet `73koKS...hZMw`, **two wallet approvals** (the page walks through them):
   * press **Check $HIVE**: live Pump coin, fee-sharing status, SOL needed (the preflight asks for 1.09 SOL: 2 x 0.5 dev buys + rent/fee headroom; devnet spent 0.02 SOL on rent and fees for everything);
   * press **Launch**. **Approval 1** (one prompt, 3 transactions): $HIVE fee sharing -> 100% to the vault (skipped if
     already set, then 2 transactions), create BEE, create HONEY;
   * **Approval 2** (one prompt, 4 transactions, about 10-20 s later): BEE dev buy, BEE fee sharing (80% Pip / 20% vault),
     HONEY dev buy, HONEY fee sharing;
   * write down the BEE and HONEY mints. Set `NEXT_PUBLIC_GENESIS_UI=false`.
5. Section 6 onward, then turn prelaunch off. The indexer finds BEE and HONEY by itself (every curve quoted in $HIVE).

$HIVE's fee sharing can also be set before genesis, on pump.fun or with the opt-in helper `apps/web/scripts/hive-fee-share.ts`
(prints the unsigned transaction for the creator; `--sign-devnet` signs only a throwaway key on devnet). Check it with
`hive-fee-status.ts` (read-only) or the page's Check button. For a $HIVE that already graduated, genesis cannot set it: use
pump.fun's fee-sharing page first.

**Why two approvals, not one:** a wallet simulates every transaction it is asked to sign. The dev buys and BEE/HONEY fee
sharing need the coins to exist, so they can only be signed after the creates landed. Within each approval the
transactions are packed as tightly as 1232 bytes allows. Measured on devnet: $HIVE fee sharing 965 B, create_v2 980-986 B,
multi-hop dev buy 1,098 B, BEE/HONEY fee sharing 1,042 B, each on its own, so nothing more can share a transaction without an address lookup table (which would itself cost
an extra approval to create). The dev buy goes before the fee sharing in approval 2: the fee-share transaction starts with a
sweep, so the dev buy's creator fee is split 80/20 like every later trade.

**Keeper and $HIVE.** The keeper buys $HIVE the same way for any Pump-created coin: on its curve while live, on its
canonical PumpSwap pool after graduation (`pumpswap_enabled = true`; refused for Cashback pools).

### 4d. What genesis does

Config: `config/genesis-paired-tokens.json`. **Bee / BEE** and **Honey / HONEY**, final art and metadata in
`apps/web/public/genesis/` (512 px PNGs, ~210 KB each), URIs under `https://hivelaunch.fun/genesis/`, X `https://x.com/JustPixelz`,
`devBuySol: "0.5"` each, `treasuryShareBps: 2000`. The run refuses to start on mainnet while any `placeholderMetadata` flag is set.

**Dev buy worth 0.5 SOL each.** Each is one Pump `multi_hop_swap` (pump-amm), exact-in: 0.5 SOL buys $HIVE (curve, or PumpSwap
once $HIVE graduated) and exactly that $HIVE buys the coin, in the same instruction, so no $HIVE is left over or held in
between. Minimum out: the simulated amount less 10%, scaled for the $HIVE price move of the other coin's dev buy earlier in
the same approval. One signature, journaled before broadcast, so it can never run twice. Trade-off: the middle ($HIVE) hop
charges no creator fee, so $HIVE's vault share skips ~0.3% of these two buys (~0.003 SOL). `devBuyHive` (pay with $HIVE
already held) still exists for other configs.

**Idempotent and resumable.** Each mint keypair is journaled before anything is signed and dropped once its create
landed. Each transaction's signature is journaled right before it is broadcast; a transaction that was signed but never
broadcast (because an earlier one in its batch failed) is simply rebuilt on the next run. A create counts as done only when
the Pump curve exists; fee sharing only when the live config matches the wanted `(address, bps)` exactly (a mismatch stops
the run); a dev buy only when its journaled signature landed. A rerun refuses a changed config, another wallet, cluster or
$HIVE. Operational limits: one operator, one tab, same browser and origin (journal in localStorage).

**Allocation with fewer than three coins (Pip's rule).** `hive_bps` (50%) buys $HIVE. The other 50% is split evenly among the
coins that qualified and were committed that cycle: 3 coins 16.67% each, **2 coins 25% each** (genesis: BEE, HONEY), 1 coin
50%. With no qualifying coin that 50% stays in the vault for the next cycle. Rounding dust goes to $HIVE. This replaced the
`empty_slot_to_hive` parameter (its byte is kept as `reserved`, must be 0, so the account layout and keeper offsets are unchanged).

Decisions left before mainnet: the Proxima settings in 4b, and the section 5 parameters.

## 5. Initialize (admin = deployer, then the multisig)

Parameters used on devnet are in `services/keeper/scripts/devnet.ts`. Suggested mainnet starting point for a small,
capped first phase:

| Param | Devnet | Mainnet start |
| --- | --- | --- |
| `hive_bps` | 5000 | 5000 |
| `max_targets` | 3 | 3 (fewer qualifying coins split the 50% between them, see 4d) |
| `reserved` (was `empty_slot_to_hive`) | 0 | 0 |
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
| `NEXT_PUBLIC_HIVE_PROGRAM_ID`, `NEXT_PUBLIC_HIVE_MINT`, `NEXT_PUBLIC_TREASURY_PDA` | from sections 2-5 |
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
