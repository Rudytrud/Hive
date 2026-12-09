# Devnet genesis run (Dec 8 2026)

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
