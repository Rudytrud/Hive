# Security and trust assumptions

## Mainnet plan (Dec 2026): no program, burns by hand from the dev wallet

The sections after this one describe the vault program, which is **not deployed** for the launch. What holds now:

* **Fee routing is Pump.fun's.** $HIVE, BEE and HONEY each have a Pump fee-sharing config with one shareholder, the dev wallet
  (73ko…), at 100%; Pump revokes the sharing admin when it is set, so the routing is permanent. Coins launched on the site send
  their 20% treasury share to the same wallet the same way.
* **Nothing forces the burns.** The dev wallet is a normal wallet that also holds the dev's own funds. Buybacks happen when the
  dev runs `/admin/burn`; how much and when is his call. The page suggests 100% of $HIVE's creator fees plus 20% of each
  coin's, and every claim, buy and burn is a public transaction from that wallet.
* **The burn page holds no key and has no privileges.** It builds transactions in the browser for the connected wallet and
  refuses any wallet but the fee wallet. It only builds Pump fee distributions, Pump/PumpSwap buys (exact-in, with a
  minimum out) and SPL burns of what was bought. The server side is a read-only ranking endpoint.
* **No bot key exists.** Nothing on a server can move the fees. The legacy keeper and its cron route stay idle without a
  program ID.
* **Ranking** depends on the off-chain index (`DATABASE_URL`): with a wrong or stale index the page could pick the wrong top 3,
  which the dev sees before he signs (buyers, score and reason per coin).
* **Slippage:** each buy's minimum out is the simulated amount less the chosen slippage (default 1%), scaled for earlier buys
  in the same batch. A sandwich could take up to that margin.

---

# Legacy: the vault program

**Status: not audited. Not deployed. Do not fund the vault until an independent review is complete.**

## What the program enforces

| Property | How |
|---|---|
| No withdrawals | There is no instruction that moves vault SOL or tokens to an arbitrary account. |
| Only committed targets are bought | `commit_targets` fixes mints and budgets in the cycle account; `buy_target` requires the vault token account's mint to equal the committed mint. |
| Targets are really $HIVE-paired | `commit_targets` derives each target's pump bonding-curve PDA, checks its owner, and reads quote mint, depth and mayhem flag from it. |
| Spend limits | Per-cycle cap in config; per-leg budgets in the cycle; each buy's measured SOL and $HIVE spend must stay inside them. |
| Buy-only CPI | The forwarded instruction must target the Pump or PumpSwap program and start with a whitelisted buy discriminator. |
| Buys must deliver | The vault's token balance must rise by at least `min_out`; otherwise the transaction fails. |
| Burns are exact | `burn_hive` checks the balance fell by exactly the tracked amount; `burn_target` requires the account to end at zero. |
| No duplicate cycles | One open cycle at a time; cycle accounts are PDAs by index, so a cycle cannot be created twice. |
| No stuck cycles | Burns and finalize are permissionless; after `cycle_timeout` anyone can redirect unspent earmarked $HIVE to the burn. |
| Timelock | Config changes wait `timelock_seconds` (minimum 24h, enforced in `validate`) and cannot apply mid-cycle. |
| Pause | Guardian or admin pauses; only admin unpauses. Pause blocks commit, wrap and buys. Burns and finalize stay open on purpose. |
| Arithmetic | Checked math throughout; `overflow-checks = true` in release. |

## Roles and remaining privileges

- **Upgrade authority**: can replace the program, which overrides everything above. Must be a multisig; ideally timelocked or eventually revoked.
- **Admin**: propose/apply config (keeper, guardian, caps, split, allowed buy instructions, blocklist), unpause, transfer admin (two-step, not timelocked).
- **Guardian**: pause only.
- **Keeper**: hot key on the VPS. Can open cycles, choose targets (any $HIVE-paired coin passes the on-chain check; the ranking itself is off-chain), set slippage bounds, and time buys.

## What a compromised keeper could do

- Commit targets that do not match the published ranking. Detectable: the snapshot hash and mints are on-chain and anyone can re-run `rank()`.
- Accept bad prices or sandwich its own buys, losing up to the per-cycle cap per cycle.
- It cannot withdraw, change config, or buy anything that is not a $HIVE-paired pump coin.

Mitigations: low per-cycle cap, guardian pause, alerting on ranking mismatch (not built yet), keeper key stored as a root-only file outside the repo.

## Known gaps

- No on-chain price check. An oracle or TWAP bound would remove most keeper price risk.
- The allowed-instruction list depends on Pump's instruction names staying stable; a Pump upgrade may need a (timelocked) config change.
- The site's upload limiter is in-memory and per-instance.
- Program tests run against a Pump stand-in (LiteSVM). The devnet script is the first run against the real Pump program (see docs/RESEARCH.md section 4).
- Not audited.
