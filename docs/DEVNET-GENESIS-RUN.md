# Devnet genesis run (Dec 8-9 2026)

Sections A-C below are the earlier design (genesis created $HIVE). **Section D is the current plan**: $HIVE launched outside Hive (Proxima), genesis launches only the paired coins.

Throwaway deployer `DmCmU8B9zmQH334k5MfXTDELbiymjoWtBRKHVq79b6Wc`, Hive vault `H1jQ9FwqrJNyoyU8RfkWcSrYx2s3gcZ7ZeBNay7pW3Wp`,
script `apps/web/scripts/genesis-launch.ts`. Explorer links use `?cluster=devnet`.

## A. Fresh $HIVE + both paired coins (config: devnet copy, `HIVEG` as $HIVE, BEE dev buy 1000 $HIVE)

| Coin | Mint |
| --- | --- |
| $HIVEG (stand-in $HIVE, SOL-quoted) | `CZk6RrHhWYJaUvAVReyVijrQFRjyGSUGHQCBSkhy8xut` |
| BEE (quoted in $HIVEG) | `J9Vq4MWJt3S2w3f1pkoYgJqYtV6pt8Vxwjs5eH8j6tJw` |
| HONEY (quoted in $HIVEG) | `CmgmGjpRwHv6nsPzxPKQ8p3MVViQ1L7L9RQiTrB2Z9Kn` |

Sequence: $HIVEG create, dev buy 0.05 SOL, fee sharing 100% to the vault; BEE create, dev buy, fee share; HONEY create, fee share.
A first attempt stopped at BEE ("does not fit in one transaction"): create + buy of a $HIVE-quoted coin is over 1232 bytes,
so the dev buy became its own step. The rerun resumed from the saved state without repeating $HIVEG. A third run changed
nothing (wallet balance identical, every coin "existed").

## B. Existing test $HIVE `8yQuU5GBetUpvqpSPjdyJGfnB5u9X9nzAhVxYKG1RXHG` + both paired coins (BEE 100 $HIVE, HONEY 50 $HIVE dev buys)

| Coin | Mint | create | dev buy | fee share |
| --- | --- | --- | --- | --- |
| BEE | `4JEG9sBf7FLBD9MrKCBkybkE1BmbjkJbU3Ga9D9e3Hvs` | [tx](https://explorer.solana.com/tx/46MLyAnFjLGWip8ZDRifREJcH3rw3md4BmavgAse9hUJgXAbxxwo1cJNLkZUGUyrEe798PNZ9L1edy5y4iNYhYRj?cluster=devnet) | [tx](https://explorer.solana.com/tx/o4Ya3fkrVu3zVhnYw98JWTiVXykLnFRijxgXBuLSApDPnjXx3XFzhVMreaovjR4QaMDgpsuGQAYz1rATXMyK6zW?cluster=devnet) | [tx](https://explorer.solana.com/tx/2grx6rWqBeYDBnHVUt4UTd36eFFE9YMbSe1V4DwtEsE73X8n6pBwtp2ThoKBjeJnpu8scadkA6UNkgqdEtPDWVfp?cluster=devnet) |
| HONEY | `GLb26h2ttX5dmNQB5vvFBrmHq48acTumGCzu8TEEkRSC` | [tx](https://explorer.solana.com/tx/23UEHjy6GXnVdThBAQ9EqXCSRNgkH1f8GZNq7xjjSV3UrUdWYmWAXekGzesgU1YTJTWe8n6Dy5WXT7Z5DKdhQD1y?cluster=devnet) | [tx](https://explorer.solana.com/tx/HkzZYbMDfr3q277GBMQytS8HMQafD67VjNkvPBM77om22Ya1QvsRyEnMs4NiN9H9AMLz4qtireqEteyvuHGxmHk?cluster=devnet) | [tx](https://explorer.solana.com/tx/HJqAzVMBqv2okcca9AfCrpxwVYeczP6vj6wzxSffxEi9bVz8T8Nfd8kthdy25ozLWCSQagGWFGej7a4vekebXMG?cluster=devnet) |

Both registered through `/api/launch/confirm` on a local build (HTTP 200). The hosted preview's indexer then discovered
both on its own: BEE and HONEY are listed on its Explore page.

## C. Hardened rerun (after the Codex review), fresh stand-in $HIVE, then a no-op rerun

| Coin | Mint |
| --- | --- |
| $HIVEG | `8KWaYwg9zDZqR5gcv61HmE2tebhEv6x4RKsvzYPq81wL` |
| BEE | `D2LQSz5f6P48bozoKkGg3Ns1dHfwNxDmJT8pDhZuh9tn` |
| HONEY | `6JiY87vEjRhaBcZRCgDdYeHBgdc4f1TrTaAYPigtg986` |

All steps landed on the first run with the new signature-before-broadcast journal (the saved ids were found on-chain); the
second run sent nothing. The journal file had mode 600 and no mint keys after the creates landed.

## Review

Codex (read-only) reviewed the first version and found issues in resume safety, cluster checks, fee-split verification and
the runbook order. Fixed in code: signature journaled before broadcast, finalized-commitment expiry, curve-based "create
exists", exact (address, bps) fee-share comparison, existing-$HIVE fee check, mandatory genesis-hash check, placeholder block
on mainnet, plan-drift check, mint keys purged after create, atomic 0600 journal, vault-PDA check on the page, wallet and
network blockers, ambiguous-buy wording on the normal launch form. Not implemented: a cross-tab/cross-process lock and a
restore-from-file flow (documented as operational limits in runbook 4b).

## Not tested
* The `/launch/genesis` page with a real browser wallet (it builds, renders and shares its code path with the script).
* Mainnet (by design), and a Jito bundle.
* Interrupted-mid-step resume against a live chain beyond the BEE case above; the unit tests cover resume with mocks.

## D. Proxima plan: stand-in $HIVE created OUTSIDE genesis, then paired coins only (Dec 9 2026)

Throwaway keys only (never Pip's wallet): creator `ETZpEw26kvZeqdNcYGydZDpBbXHxDNwEhDG8RWyJN6SN`, second launch wallet
`GopsEUeupgXVk62Do44h6tKNCGjVCDz8gsX1iRkKFwQq`. Log: `/workspace/hive-devnet/genesis/proxima-e2e.log`.

1. `scripts/devnet-standin-hive.ts` creates "Proxima Stand-in Hive" `CyEgDxijj13kJ49wbHipG8GyL4sTh8Ta7o7qKzLpnauJ` (plain SOL-quoted Pump coin, 0.2 SOL dev buy) with the creator key.
2. `hive-fee-status.ts`: `ABSENT` (fees still go to the creator); with `EXPECTED_CREATOR` it confirms the creator is the curve's creator.
3. `hive-fee-share.ts` as a different wallet is refused ("not $HIVE's creator"); in build mode it prints the unsigned transaction; `--sign-devnet` with the creator's throwaway key landed: [tx](https://explorer.solana.com/tx/3B2CSsjyxEgp4ARe3TDXZB3DdUzXvHBuZUaFkahQbVMPRbkkoDrSYaEeRANNV1buYAkpZnoNRy5tprpqFVxQ3KZg?cluster=devnet). Status then `MATCH`, admin = expected creator; a second run is a no-op.
4. Genesis (`HIVE_MINT=CyEg...`, BEE dev buy 1000 $HIVE, HONEY 0): BEE `5DoPbFge7n8HBBxS9DLW4ykP2hhQPa7ZQe2azD4NZbJT`, HONEY `4nG4JFGYdJpnEBtFVunpEnHN9FHaXhZeF5DkvxW1dcFe` (create, dev buy, fee share all landed); the rerun sent nothing and reported both as `existed`. Both curves read back as quoted in the stand-in $HIVE, not complete, not Mayhem.
5. Funding path, second wallet with no $HIVE: without the flag the preflight stopped before signing ("dev buys need 1050000000 base units, wallet holds 0"). With `BUY_HIVE_SOL=0.05` it bought $HIVE, re-checked, then launched BEE `FQ8Fx9ZjF3hzEbqjCUkDkqaapFLJbKmZtVv5jqxGxq3X` and HONEY `5DYAkGDDizr7tyZb6Roqzk3GpkHHTVa3Q4PnZvm9dVTn`.

Not done: the site/indexer pick-up check against this stand-in (the local Postgres no longer exists and the hosted preview's indexer is configured for its own $HIVE, `8yQu...`). The on-chain fact the indexer keys on, each curve's `quoteMint` equal to the configured $HIVE, was read back for all four coins.

## E. Mainnet prep: two approvals, devBuySol multi-hop (Dec 9 2026)

Throwaway creator/launch key `ETZpEw26kvZeqdNcYGydZDpBbXHxDNwEhDG8RWyJN6SN` (plays Pip's role). Config: the shipped mainnet
config with `devBuySol: "0.05"` (devnet curves are tiny). Log: `/workspace/hive-devnet/genesis/mainnetprep-e2e.log`.

Final run, fresh stand-in $HIVE `E9512cowTGDcajPQGhFeYLcXxQJyZGZzrtpTRVk1QTzY` with fee sharing **not** set:

* approval 1 (3 transactions): $HIVE fee sharing -> 100% vault (965 B), BEE create (980 B), HONEY create (986 B);
* approval 2 (4 transactions): BEE dev buy as one SOL -> $HIVE -> BEE multi-hop (1,098 B), BEE fee sharing 80/20 (1,042 B),
  HONEY dev buy, HONEY fee sharing;
* BEE `3zo4K5TmabcU3kqBTRYqkRKd9W1zGMA95L5SGQEM5sUT`, HONEY `FhoUXUocjHdHvzUKmHK89rrqd9LWKqj6M65xuBvqWADY`;
* rerun: 0 approvals, nothing sent. Cost: 0.1 SOL dev buys + 0.020 SOL rent and fees.

Found along the way (fixed): (1) a dev buy built before its coin's fee sharing landed is fine, but the second coin's
multi-hop must allow for the first coin's $HIVE buy in the same approval (devnet's thin $HIVE curve moved ~16%): its minimum
out is now scaled by a simulated $HIVE quote; (2) create + fee sharing never fits one transaction, so fee sharing rides in
approval 2 after the dev buy. Earlier run on `HG4kEe…`: BEE `AwiJCV11…`, HONEY `23Lkafbh…`; their sharing configs read back
80/20 with the admin revoked (permanent), and $HIVE's as 100% vault, admin revoked.
