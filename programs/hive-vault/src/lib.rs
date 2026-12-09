//! hive-vault: program-controlled treasury for the Hive flywheel.
//!
//! The vault only ever does three things with value: buy $HIVE, buy a target
//! that was committed on-chain before any buy, and burn what it bought.
//! There is no withdraw instruction. See docs/SECURITY.md for trust assumptions.
//!
//! NOT AUDITED. Do not hold real funds until an independent review is done.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program_pack::Pack;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    system_instruction,
};
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token::spl_token::native_mint::ID as NATIVE_MINT;
use anchor_spl::token_2022::spl_token_2022::{
    self,
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
};
use anchor_spl::token_interface::{self, Burn, CloseAccount, Mint, TokenAccount, TokenInterface};

declare_id!("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS"); // placeholder, replaced at deploy

// Accounts are boxed (heap) throughout: unboxed, BuyHive and BuyTarget overflowed the 4 KB
// SBF stack frame and crashed with an access violation (found by tests/vault.rs).

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"sol_vault";
pub const PENDING_SEED: &[u8] = b"pending_config";
pub const CYCLE_SEED: &[u8] = b"cycle";
pub const PRICE_SEED: &[u8] = b"price";
pub const PRICE_SAMPLES: usize = 8;
pub const BONDING_CURVE_SEED: &[u8] = b"bonding-curve";

pub const PUMP_PROGRAM_ID: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
pub const PUMP_AMM_PROGRAM_ID: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
pub const CURVE_BUY: [u8; 8] = [184, 23, 238, 97, 103, 197, 211, 61];
pub const SWAP_BUY: [u8; 8] = [194, 171, 28, 70, 104, 77, 91, 47];

pub const BPS: u64 = 10_000;
pub const MAX_TARGETS: usize = 3;
pub const MAIN_LEG: u8 = 255;
pub const MIN_TIMELOCK: i64 = 24 * 60 * 60;

// Pump BondingCurve layout, from the official IDL in @pump-fun/pump-sdk 4.3.1.
// 8 disc | 5 x u64 | complete | creator(32) | is_mayhem | is_cashback | quote_mint(32)
// | creator_fee_bps u64 | can_edit | is_holder_reward | creator_fee u64 | protocol_fees u64 | depth u8
pub const CURVE_MAYHEM_OFFSET: usize = 81;
pub const CURVE_QUOTE_MINT_OFFSET: usize = 83;
pub const CURVE_DEPTH_OFFSET: usize = 141;
pub const CURVE_MIN_LEN: usize = 142;

#[program]
pub mod hive_vault {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, params: Params) -> Result<()> {
        require!(
            ctx.accounts.program.programdata_address()? == Some(ctx.accounts.program_data.key())
                && ctx.accounts.program_data.upgrade_authority_address
                    == Some(ctx.accounts.admin.key()),
            HiveError::NotUpgradeAuthority
        );
        validate_mint(&ctx.accounts.hive_mint.to_account_info())?;
        params.validate()?;
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.pending_admin = Pubkey::default();
        c.hive_mint = ctx.accounts.hive_mint.key();
        c.pump_program = PUMP_PROGRAM_ID;
        c.pump_amm_program = PUMP_AMM_PROGRAM_ID;
        c.paused = false;
        c.params = params;
        c.version = 1;
        c.cycle_count = 0;
        c.open_cycle = false;
        c.last_cycle_ts = 0;
        c.bump = ctx.bumps.config;
        c.vault_bump = ctx.bumps.vault;
        Ok(())
    }

    // ---- governance -------------------------------------------------------

    pub fn propose_config(ctx: Context<ProposeConfig>, params: Params) -> Result<()> {
        params.validate()?;
        let now = Clock::get()?.unix_timestamp;
        let p = &mut ctx.accounts.pending;
        p.params = params;
        p.eta = now
            .checked_add(ctx.accounts.config.params.timelock_seconds)
            .ok_or(HiveError::Overflow)?;
        p.bump = ctx.bumps.pending;
        emit!(ConfigProposed { eta: p.eta });
        Ok(())
    }

    pub fn apply_config(ctx: Context<ApplyConfig>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= ctx.accounts.pending.eta, HiveError::TimelockActive);
        require!(!ctx.accounts.config.open_cycle, HiveError::CycleOpen);
        ctx.accounts.pending.params.validate()?;
        let c = &mut ctx.accounts.config;
        c.params = ctx.accounts.pending.params.clone();
        c.version = c.version.checked_add(1).ok_or(HiveError::Overflow)?;
        emit!(ConfigApplied { version: c.version });
        Ok(())
    }

    pub fn cancel_config(_ctx: Context<ApplyConfig>) -> Result<()> {
        Ok(())
    }

    /// Guardian or admin can pause at once. Only the admin can unpause.
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let who = ctx.accounts.authority.key();
        if paused {
            require!(
                who == c.admin || who == c.params.guardian,
                HiveError::Unauthorized
            );
        } else {
            require!(who == c.admin, HiveError::Unauthorized);
        }
        c.paused = paused;
        emit!(PauseSet { paused, by: who });
        Ok(())
    }

    pub fn transfer_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.pending_admin = new_admin;
        Ok(())
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(
            c.pending_admin != Pubkey::default(),
            HiveError::Unauthorized
        );
        require_keys_eq!(
            ctx.accounts.new_admin.key(),
            c.pending_admin,
            HiveError::Unauthorized
        );
        c.admin = c.pending_admin;
        c.pending_admin = Pubkey::default();
        Ok(())
    }

    // ---- cycle ------------------------------------------------------------

    /// Records a reserve observation from the canonical market for this mint.
    pub fn record_price<'info>(
        ctx: Context<'_, '_, 'info, 'info, RecordPrice<'info>>,
        mint: Pubkey,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        let (quote, quote_program) = if mint == cfg.hive_mint {
            (NATIVE_MINT, None)
        } else {
            (cfg.hive_mint, Some(*ctx.accounts.hive_mint.to_account_info().owner))
        };
        let mut market = ctx.remaining_accounts.iter();
        let ([base, quote], _) = read_market(&mut market, mint, quote, quote_program)?;
        require!(market.next().is_none(), HiveError::BadTradeAccounts);

        let log = &mut ctx.accounts.price_log;
        let now = Clock::get()?.unix_timestamp;
        let head = usize::from(log.head);
        if log.count > 0 {
            let previous = &log.samples[(head + PRICE_SAMPLES - 1) % PRICE_SAMPLES];
            require!(
                now.saturating_sub(previous.ts) >= cfg.params.sample_spacing,
                HiveError::TooSoon
            );
        }
        log.mint = mint;
        log.samples[head] = PriceSample {
            ts: now,
            base,
            quote,
        };
        log.head = ((head + 1) % PRICE_SAMPLES) as u8;
        log.count = (log.count + 1).min(PRICE_SAMPLES as u8);
        log.bump = ctx.bumps.price_log;
        Ok(())
    }

    /// Opens a cycle and fixes its targets and budgets before any buy.
    /// Supply [mint, curve] for HIVE then for each target in order.
    /// For each completed curve append [pool, pool_base_account, pool_quote_account].
    /// Follow each market with its PriceLog PDA.
    pub fn commit_targets<'info>(
        ctx: Context<'_, '_, 'info, 'info, CommitTargets<'info>>,
        snapshot_hash: [u8; 32],
        targets: Vec<Pubkey>,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, HiveError::Paused);
        require!(!cfg.open_cycle, HiveError::CycleOpen);
        require!(
            now.saturating_sub(cfg.last_cycle_ts) >= cfg.params.min_cycle_interval,
            HiveError::TooSoon
        );
        let max_targets = cfg.params.max_targets as usize;
        require!(targets.len() <= max_targets, HiveError::TooManyTargets);

        let mut fixed = [Pubkey::default(); MAX_TARGETS];
        for (i, mint) in targets.iter().enumerate() {
            require!(
                *mint != cfg.hive_mint && *mint != Pubkey::default(),
                HiveError::InvalidTarget
            );
            require!(!targets[..i].contains(mint), HiveError::InvalidTarget);
            require!(
                !cfg.params.blocklist.contains(mint),
                HiveError::InvalidTarget
            );
            fixed[i] = *mint;
        }

        let mut markets = ctx.remaining_accounts.iter();
        let (hive_ref, hive_program) = read_market(&mut markets, cfg.hive_mint, NATIVE_MINT, None)?;
        require_keys_eq!(
            *ctx.accounts.vault_hive.to_account_info().owner,
            hive_program,
            HiveError::BadVaultAccount
        );
        check_commit_market(
            &mut markets,
            cfg.hive_mint,
            hive_ref,
            cfg.params.min_sol_liquidity,
            &cfg.params,
            now,
        )?;
        let mut target_refs = [[0; 2]; MAX_TARGETS];
        for (reference, mint) in target_refs.iter_mut().zip(&targets) {
            (*reference, _) = read_market(&mut markets, *mint, cfg.hive_mint, Some(hive_program))?;
            check_commit_market(
                &mut markets,
                *mint,
                *reference,
                cfg.params.min_hive_liquidity,
                &cfg.params,
                now,
            )?;
        }
        require!(markets.next().is_none(), HiveError::BadTradeAccounts);

        // SOL budget: what the vault holds above rent, capped per cycle.
        let rent_floor = Rent::get()?.minimum_balance(0);
        let available = ctx.accounts.vault.lamports().saturating_sub(rent_floor);
        require!(
            available >= cfg.params.min_vault_lamports,
            HiveError::BelowMinimum
        );
        let budget = available.min(cfg.params.max_spend_per_cycle);
        let (main_sol, slot_sol) = split(budget, &cfg.params, targets.len())?;

        // $HIVE that arrived as fee share from paired coins follows the same split.
        let (main_hive, slot_hive) =
            split(ctx.accounts.vault_hive.amount, &cfg.params, targets.len())?;

        let cy = &mut ctx.accounts.cycle;
        cy.id = cfg.cycle_count;
        cy.snapshot_hash = snapshot_hash;
        cy.targets = fixed;
        cy.target_count = targets.len() as u8;
        cy.budget = budget;
        cy.main_sol_budget = main_sol;
        cy.slot_sol_budget = slot_sol;
        cy.sol_spent_main = 0;
        cy.sol_spent_target = [0; MAX_TARGETS];
        cy.hive_to_burn = main_hive;
        cy.hive_for_target = [0; MAX_TARGETS];
        for i in 0..targets.len() {
            cy.hive_for_target[i] = slot_hive;
        }
        cy.hive_burned = 0;
        cy.child_bought = [0; MAX_TARGETS];
        cy.child_burned = [0; MAX_TARGETS];
        cy.started_at = now;
        cy.finalized = false;
        cy.outcome = 0;
        cy.bump = ctx.bumps.cycle;
        cy.hive_ref = hive_ref;
        cy.target_refs = target_refs;

        let cfg = &mut ctx.accounts.config;
        cfg.open_cycle = true;
        cfg.cycle_count = cfg.cycle_count.checked_add(1).ok_or(HiveError::Overflow)?;
        emit!(CycleCommitted {
            id: cy.id,
            snapshot_hash,
            targets: fixed,
            budget
        });
        Ok(())
    }

    /// Closes the vault's wSOL account back into the vault. Permissionless: SOL only moves home.
    pub fn unwrap_sol(ctx: Context<UnwrapSol>) -> Result<()> {
        let seeds: &[&[u8]] = &[VAULT_SEED, &[ctx.accounts.config.vault_bump]];
        token_interface::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.vault_wsol.to_account_info(),
                destination: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.vault.to_account_info(),
            },
            &[seeds],
        ))
    }

    /// Buys $HIVE with vault SOL through Pump or PumpSwap.
    /// leg = MAIN_LEG buys $HIVE to burn; leg = i buys $HIVE earmarked for target i.
    /// The trade CPI receives the validated remaining_accounts in the supplied order.
    pub fn buy_hive<'info>(
        ctx: Context<'_, '_, 'info, 'info, BuyHive<'info>>,
        leg: u8,
        max_sol: u64,
        min_hive_out: u64,
        data: Vec<u8>,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, HiveError::Paused);
        let route = Route::parse(cfg, ctx.accounts.trade_program.key(), &data)?;
        let cy = &ctx.accounts.cycle;
        let remaining_budget = if leg == MAIN_LEG {
            cy.main_sol_budget.saturating_sub(cy.sol_spent_main)
        } else {
            require!(
                (leg as usize) < cy.target_count as usize,
                HiveError::InvalidTarget
            );
            cy.slot_sol_budget
                .saturating_sub(cy.sol_spent_target[leg as usize])
        };
        require!(max_sol <= remaining_budget, HiveError::OverBudget);

        let live = route.validate(
            ctx.remaining_accounts,
            &ctx.accounts.curve,
            &ctx.accounts.vault,
            &ctx.accounts.vault_hive,
            &ctx.accounts.vault_wsol,
        )?;
        check_price(live, cy.hive_ref, cfg.params.max_price_move_bps)?;
        // Include prior unsolicited lamport deposits in the wrapped balance baseline.
        sync_wsol(&ctx.accounts.vault_wsol)?;
        ctx.accounts.vault_wsol.reload()?;
        let sol_before = total_sol(&ctx.accounts.vault, &ctx.accounts.vault_wsol);
        if route == Route::Swap {
            // Wrap exactly the venue's exact-in quote amount (buy_exact_quote_in_v2 arg 0), not the
            // whole cap: PumpSwap may also bill the buyer native rent (e.g. its volume accumulator),
            // which must stay payable from native SOL. Both count toward `spent` below.
            let quote_in = u64::from_le_bytes(data[8..16].try_into().unwrap());
            require!(quote_in <= max_sol, HiveError::OverBudget);
            wrap_for_buy(&ctx.accounts, quote_in)?;
        }
        let hive_before = ctx.accounts.vault_hive.amount;
        forward(
            &ctx.accounts.trade_program,
            ctx.remaining_accounts,
            &ctx.accounts.vault,
            cfg.vault_bump,
            data,
        )?;
        ctx.accounts.vault_hive.reload()?;
        ctx.accounts.vault_wsol.reload()?;
        check_vault_rent(&ctx.accounts.vault)?;
        let sol_after = total_sol(&ctx.accounts.vault, &ctx.accounts.vault_wsol);
        let spent = u64::try_from(sol_before.saturating_sub(sol_after))
            .map_err(|_| HiveError::OverBudget)?;
        let received = ctx
            .accounts
            .vault_hive
            .amount
            .checked_sub(hive_before)
            .ok_or(HiveError::BalanceWentDown)?;
        require!(spent <= max_sol, HiveError::OverBudget);
        check_impact(live, spent, cfg.params.max_impact_bps)?;
        check_fill(
            live,
            spent,
            received,
            min_hive_out,
            cfg.params.max_slippage_bps,
        )?;

        let cy = &mut ctx.accounts.cycle;
        cy.hive_ref = advance_ref(cy.hive_ref, spent, received)?;
        if leg == MAIN_LEG {
            cy.sol_spent_main = cy
                .sol_spent_main
                .checked_add(spent)
                .ok_or(HiveError::Overflow)?;
            cy.hive_to_burn = cy
                .hive_to_burn
                .checked_add(received)
                .ok_or(HiveError::Overflow)?;
        } else {
            let i = leg as usize;
            cy.sol_spent_target[i] = cy.sol_spent_target[i]
                .checked_add(spent)
                .ok_or(HiveError::Overflow)?;
            cy.hive_for_target[i] = cy.hive_for_target[i]
                .checked_add(received)
                .ok_or(HiveError::Overflow)?;
        }
        emit!(BuyExecuted {
            cycle: cy.id,
            leg,
            mint: ctx.accounts.config.hive_mint,
            spent,
            received
        });
        Ok(())
    }

    /// Buys committed target `index` with the $HIVE earmarked for it.
    pub fn buy_target<'info>(
        ctx: Context<'_, '_, 'info, 'info, BuyTarget<'info>>,
        index: u8,
        max_hive_in: u64,
        max_sol: u64,
        min_out: u64,
        data: Vec<u8>,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, HiveError::Paused);
        let route = Route::parse(cfg, ctx.accounts.trade_program.key(), &data)?;
        let i = index as usize;
        let cy = &ctx.accounts.cycle;
        require!(i < cy.target_count as usize, HiveError::InvalidTarget);
        // The committed mint cannot be swapped for another at execution time.
        require_keys_eq!(
            ctx.accounts.vault_child.mint,
            cy.targets[i],
            HiveError::InvalidTarget
        );
        require!(max_hive_in <= cy.hive_for_target[i], HiveError::OverBudget);
        require!(
            max_sol <= cy.slot_sol_budget.saturating_sub(cy.sol_spent_target[i]),
            HiveError::OverBudget
        );

        let live = route.validate(
            ctx.remaining_accounts,
            &ctx.accounts.curve,
            &ctx.accounts.vault,
            &ctx.accounts.vault_child,
            &ctx.accounts.vault_hive,
        )?;
        check_price(live, cy.target_refs[i], cfg.params.max_price_move_bps)?;
        let fee_atas = route.new_fee_atas(ctx.remaining_accounts);
        sync_wsol(&ctx.accounts.vault_wsol)?;
        ctx.accounts.vault_wsol.reload()?;
        let sol_before = total_sol(&ctx.accounts.vault, &ctx.accounts.vault_wsol);
        let wsol_before = ctx.accounts.vault_wsol.amount;
        let hive_before = ctx.accounts.vault_hive.amount;
        let child_before = ctx.accounts.vault_child.amount;
        forward(
            &ctx.accounts.trade_program,
            ctx.remaining_accounts,
            &ctx.accounts.vault,
            cfg.vault_bump,
            data,
        )?;
        ctx.accounts.vault_hive.reload()?;
        ctx.accounts.vault_child.reload()?;
        ctx.accounts.vault_wsol.reload()?;
        check_vault_rent(&ctx.accounts.vault)?;
        require!(
            ctx.accounts.vault_wsol.amount >= wsol_before,
            HiveError::OverBudget
        );
        let sol_spent = u64::try_from(
            sol_before.saturating_sub(total_sol(&ctx.accounts.vault, &ctx.accounts.vault_wsol)),
        )
        .map_err(|_| HiveError::OverBudget)?;
        require!(
            sol_spent <= fee_ata_rent(
                fee_atas,
                ctx.accounts.vault_hive.to_account_info().owner,
                ctx.accounts.vault_hive.mint,
                &Rent::get()?,
            )?,
            HiveError::OverBudget
        );
        let hive_spent = hive_before.saturating_sub(ctx.accounts.vault_hive.amount);
        let received = ctx
            .accounts
            .vault_child
            .amount
            .checked_sub(child_before)
            .ok_or(HiveError::BalanceWentDown)?;
        require!(
            hive_spent <= max_hive_in && sol_spent <= max_sol,
            HiveError::OverBudget
        );
        check_impact(live, hive_spent, cfg.params.max_impact_bps)?;
        check_fill(
            live,
            hive_spent,
            received,
            min_out,
            cfg.params.max_slippage_bps,
        )?;

        let cy = &mut ctx.accounts.cycle;
        cy.target_refs[i] = advance_ref(cy.target_refs[i], hive_spent, received)?;
        cy.hive_for_target[i] = cy.hive_for_target[i]
            .checked_sub(hive_spent)
            .ok_or(HiveError::Overflow)?;
        cy.sol_spent_target[i] = cy.sol_spent_target[i]
            .checked_add(sol_spent)
            .ok_or(HiveError::Overflow)?;
        cy.child_bought[i] = cy.child_bought[i]
            .checked_add(received)
            .ok_or(HiveError::Overflow)?;
        emit!(BuyExecuted {
            cycle: cy.id,
            leg: index,
            mint: cy.targets[i],
            spent: hive_spent,
            received
        });
        Ok(())
    }

    /// If a target cannot be bought, its earmarked $HIVE is burned instead.
    /// Keeper any time; anyone after the cycle timeout. It can only increase burns.
    pub fn reassign_to_burn(ctx: Context<Reassign>, index: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &ctx.accounts.config;
        let cy = &mut ctx.accounts.cycle;
        let timed_out = now.saturating_sub(cy.started_at) >= cfg.params.cycle_timeout;
        require!(
            ctx.accounts.caller.key() == cfg.params.keeper || timed_out,
            HiveError::Unauthorized
        );
        let i = index as usize;
        require!(i < MAX_TARGETS, HiveError::InvalidTarget);
        cy.hive_to_burn = cy
            .hive_to_burn
            .checked_add(cy.hive_for_target[i])
            .ok_or(HiveError::Overflow)?;
        cy.hive_for_target[i] = 0;
        Ok(())
    }

    /// Burns the cycle's $HIVE. Permissionless: it can only destroy vault tokens.
    pub fn burn_hive(ctx: Context<BurnHive>) -> Result<()> {
        let amount = ctx.accounts.cycle.hive_to_burn;
        require!(amount > 0, HiveError::NothingToBurn);
        let before = ctx.accounts.vault_hive.amount;
        burn_from_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.hive_mint,
            &ctx.accounts.vault_hive,
            &ctx.accounts.vault,
            ctx.accounts.config.vault_bump,
            amount,
        )?;
        ctx.accounts.vault_hive.reload()?;
        require!(
            before.checked_sub(ctx.accounts.vault_hive.amount) == Some(amount),
            HiveError::BurnMismatch
        );
        let cy = &mut ctx.accounts.cycle;
        cy.hive_to_burn = 0;
        cy.hive_burned = cy
            .hive_burned
            .checked_add(amount)
            .ok_or(HiveError::Overflow)?;
        emit!(Burned {
            cycle: cy.id,
            mint: ctx.accounts.hive_mint.key(),
            amount
        });
        Ok(())
    }

    /// Burns the outstanding tracked purchase of committed target `index`. Permissionless.
    pub fn burn_target(ctx: Context<BurnTarget>, index: u8) -> Result<()> {
        let i = index as usize;
        require!(
            i < ctx.accounts.cycle.target_count as usize,
            HiveError::InvalidTarget
        );
        require_keys_eq!(
            ctx.accounts.child_mint.key(),
            ctx.accounts.cycle.targets[i],
            HiveError::InvalidTarget
        );
        let cy = &ctx.accounts.cycle;
        let amount = cy.child_bought[i]
            .checked_sub(cy.child_burned[i])
            .ok_or(HiveError::BurnMismatch)?;
        let before = ctx.accounts.vault_child.amount;
        require!(amount > 0, HiveError::NothingToBurn);
        burn_from_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.child_mint,
            &ctx.accounts.vault_child,
            &ctx.accounts.vault,
            ctx.accounts.config.vault_bump,
            amount,
        )?;
        ctx.accounts.vault_child.reload()?;
        require!(
            before.checked_sub(ctx.accounts.vault_child.amount) == Some(amount),
            HiveError::BurnMismatch
        );
        let cy = &mut ctx.accounts.cycle;
        cy.child_burned[i] = cy.child_burned[i]
            .checked_add(amount)
            .ok_or(HiveError::Overflow)?;
        emit!(Burned {
            cycle: cy.id,
            mint: ctx.accounts.child_mint.key(),
            amount
        });
        Ok(())
    }

    /// Closes a settled cycle. The keeper may close early and anyone may close after timeout.
    pub fn finalize_cycle(ctx: Context<Finalize>) -> Result<()> {
        let cy = &mut ctx.accounts.cycle;
        let now = Clock::get()?.unix_timestamp;
        let params = &ctx.accounts.config.params;
        require!(
            ctx.accounts.caller.key() == params.keeper
                || now.saturating_sub(cy.started_at) >= params.cycle_timeout,
            HiveError::Unauthorized
        );
        require!(cy.hive_to_burn == 0, HiveError::UnburnedTokens);
        for i in 0..MAX_TARGETS {
            require!(cy.hive_for_target[i] == 0, HiveError::UnburnedTokens);
            require!(
                cy.child_burned[i] >= cy.child_bought[i],
                HiveError::UnburnedTokens
            );
        }
        cy.finalized = true;
        cy.outcome = 1;
        let cfg = &mut ctx.accounts.config;
        cfg.open_cycle = false;
        cfg.last_cycle_ts = now;
        emit!(CycleFinalized {
            id: cy.id,
            sol_spent: cy
                .sol_spent_main
                .saturating_add(cy.sol_spent_target.iter().sum()),
            hive_burned: cy.hive_burned,
        });
        Ok(())
    }
    /// Releases a timed-out cycle without clearing any token liability or moving funds.
    /// HIVE can be allocated again by the next commit. Residual child balances stay
    /// in the vault, outside the burn credit of subsequent cycles.
    pub fn abandon_cycle(ctx: Context<Finalize>) -> Result<()> {
        let cfg = &mut ctx.accounts.config;
        let cy = &mut ctx.accounts.cycle;
        let now = Clock::get()?.unix_timestamp;
        require_keys_eq!(
            ctx.accounts.caller.key(),
            cfg.admin,
            HiveError::Unauthorized
        );
        require!(
            now.saturating_sub(cy.started_at) >= cfg.params.cycle_timeout,
            HiveError::CycleActive
        );
        let hive_unburned = cy
            .hive_for_target
            .iter()
            .try_fold(cy.hive_to_burn, |sum, amount| {
                sum.checked_add(*amount).ok_or(HiveError::Overflow)
            })?;
        let child_unburned =
            std::array::from_fn(|i| cy.child_bought[i].saturating_sub(cy.child_burned[i]));
        cy.finalized = true;
        cy.outcome = 2;
        cfg.open_cycle = false;
        cfg.last_cycle_ts = now;
        emit!(CycleAbandoned {
            id: cy.id,
            hive_unburned,
            child_unburned
        });
        Ok(())
    }
}

// ---- helpers --------------------------------------------------------------

/// Returns (main share, per-target slot). main + slot * targets <= total; the rest stays in the vault.
pub fn split(total: u64, p: &Params, targets: usize) -> Result<(u64, u64)> {
    let main_base = (total as u128)
        .checked_mul(p.hive_bps as u128)
        .ok_or(HiveError::Overflow)?
        / BPS as u128;
    let main_base = main_base as u64;
    let ecosystem = total.checked_sub(main_base).ok_or(HiveError::Overflow)?;
    let slots = p.max_targets as u64;
    let slot = if slots == 0 { 0 } else { ecosystem / slots };
    let dust = ecosystem - slot * slots;
    let empty = slot * (slots - targets as u64);
    let main = main_base + dust + if p.empty_slot_to_hive { empty } else { 0 };
    Ok((main, slot))
}

type Reserves = [u64; 2];

fn validate_mint(info: &AccountInfo) -> Result<()> {
    let bytes = info.try_borrow_data()?;
    if info.owner == &spl_token_2022::ID {
        let mint = StateWithExtensions::<spl_token_2022::state::Mint>::unpack(&bytes)?;
        require!(mint.base.freeze_authority.is_none(), HiveError::UnsafeMint);
        for extension in mint.get_extension_types()? {
            require!(
                !matches!(
                    extension,
                    ExtensionType::PermanentDelegate
                        | ExtensionType::TransferHook
                        | ExtensionType::TransferFeeConfig
                        | ExtensionType::NonTransferable
                        | ExtensionType::DefaultAccountState
                ),
                HiveError::UnsafeMint
            );
        }
    } else {
        require_keys_eq!(*info.owner, anchor_spl::token::ID, HiveError::UnsafeMint);
        let mint = anchor_spl::token::spl_token::state::Mint::unpack(&bytes)?;
        require!(mint.freeze_authority.is_none(), HiveError::UnsafeMint);
    }
    Ok(())
}

fn read_curve(curve: &AccountInfo, base: Pubkey, quote: Pubkey) -> Result<(bool, Reserves)> {
    let expected =
        Pubkey::find_program_address(&[BONDING_CURVE_SEED, base.as_ref()], &PUMP_PROGRAM_ID).0;
    require_keys_eq!(curve.key(), expected, HiveError::BadCurveAccount);
    require_keys_eq!(*curve.owner, PUMP_PROGRAM_ID, HiveError::BadCurveAccount);
    let data = curve.try_borrow_data()?;
    require!(
        data.len() >= CURVE_QUOTE_MINT_OFFSET + 32
            && data[..8] == [23, 183, 248, 55, 96, 216, 172, 96]
            && data[48] <= 1,
        HiveError::BadCurveAccount
    );
    let stored_quote = if quote == NATIVE_MINT {
        Pubkey::default()
    } else {
        quote
    };
    require!(
        data[CURVE_QUOTE_MINT_OFFSET..CURVE_QUOTE_MINT_OFFSET + 32] == stored_quote.to_bytes(),
        HiveError::NotHivePaired
    );
    if quote != NATIVE_MINT {
        require!(
            data.len() >= CURVE_MIN_LEN
                && data[CURVE_MAYHEM_OFFSET] == 0
                && data[CURVE_DEPTH_OFFSET] == 1,
            HiveError::NotHivePaired
        );
    }
    Ok((
        data[48] == 1,
        [
            u64::from_le_bytes(data[8..16].try_into().unwrap()),
            u64::from_le_bytes(data[16..24].try_into().unwrap()),
        ],
    ))
}

fn pool_balance(account: &AccountInfo, pool: Pubkey, mint: Pubkey, program: Pubkey) -> Result<u64> {
    require_keys_eq!(*account.owner, program, HiveError::BadTradeAccounts);
    let data = account.try_borrow_data()?;
    let token = StateWithExtensions::<spl_token_2022::state::Account>::unpack(&data)?.base;
    require_keys_eq!(token.mint, mint, HiveError::BadTradeAccounts);
    require_keys_eq!(token.owner, pool, HiveError::BadTradeAccounts);
    Ok(token.amount)
}

#[inline(never)]
fn read_pool(
    pool: &AccountInfo,
    base_ta: &AccountInfo,
    quote_ta: &AccountInfo,
    base: Pubkey,
    quote: Pubkey,
    programs: [Pubkey; 2],
) -> Result<Reserves> {
    let authority =
        Pubkey::find_program_address(&[b"pool-authority", base.as_ref()], &PUMP_PROGRAM_ID).0;
    let expected = Pubkey::find_program_address(
        &[
            b"pool",
            &0u16.to_le_bytes(),
            authority.as_ref(),
            base.as_ref(),
            quote.as_ref(),
        ],
        &PUMP_AMM_PROGRAM_ID,
    )
    .0;
    require_keys_eq!(pool.key(), expected, HiveError::BadTradeAccounts);
    require_keys_eq!(
        *pool.owner,
        PUMP_AMM_PROGRAM_ID,
        HiveError::BadTradeAccounts
    );
    let data = pool.try_borrow_data()?;
    require!(
        data.len() >= 261
            && data[..8] == [241, 154, 109, 4, 17, 177, 109, 188]
            && data[9..11] == [0, 0]
            && data[11..43] == authority.to_bytes()
            && data[43..75] == base.to_bytes()
            && data[75..107] == quote.to_bytes()
            && data[139..171] == base_ta.key().to_bytes()
            && data[171..203] == quote_ta.key().to_bytes(),
        HiveError::BadTradeAccounts
    );
    // Effective quote reserve = pool balance + signed virtual offset, as in the Pump SDK
    // (quoteReserve.add(virtualQuoteReserves)). A negative offset must lower the reserve.
    let virtual_quote = i128::from_le_bytes(data[245..261].try_into().unwrap());
    let base_amount = pool_balance(base_ta, expected, base, programs[0])?;
    let quote_amount = pool_balance(quote_ta, expected, quote, programs[1])?;
    let effective = i128::from(quote_amount)
        .checked_add(virtual_quote)
        .ok_or(HiveError::Overflow)?;
    require!(effective > 0, HiveError::BadTradeAccounts);
    Ok([
        base_amount,
        u64::try_from(effective).map_err(|_| HiveError::Overflow)?,
    ])
}

#[inline(never)]
fn read_market<'a, 'info>(
    accounts: &mut std::slice::Iter<'a, AccountInfo<'info>>,
    base: Pubkey,
    quote: Pubkey,
    quote_program: Option<Pubkey>,
) -> Result<(Reserves, Pubkey)> {
    let mint = accounts.next().ok_or(HiveError::BadTradeAccounts)?;
    let curve = accounts.next().ok_or(HiveError::BadTradeAccounts)?;
    require_keys_eq!(mint.key(), base, HiveError::BadTradeAccounts);
    validate_mint(mint)?;
    let (complete, mut reserves) = read_curve(curve, base, quote)?;
    if complete {
        let pool = accounts.next().ok_or(HiveError::BadTradeAccounts)?;
        let base_ta = accounts.next().ok_or(HiveError::BadTradeAccounts)?;
        let quote_ta = accounts.next().ok_or(HiveError::BadTradeAccounts)?;
        reserves = read_pool(
            pool,
            base_ta,
            quote_ta,
            base,
            quote,
            [*mint.owner, quote_program.unwrap_or(anchor_spl::token::ID)],
        )?;
    }
    require!(
        reserves[0] > 0 && reserves[1] > 0,
        HiveError::BadTradeAccounts
    );
    Ok((reserves, *mint.owner))
}

#[inline(never)]
fn check_commit_market(
    markets: &mut std::slice::Iter<AccountInfo>,
    mint: Pubkey,
    live: Reserves,
    min_liquidity: u64,
    params: &Params,
    now: i64,
) -> Result<()> {
    require!(live[1] >= min_liquidity, HiveError::LowLiquidity);
    let info = markets.next().ok_or(HiveError::BadTradeAccounts)?;
    let (address, bump) = Pubkey::find_program_address(&[PRICE_SEED, mint.as_ref()], &ID);
    require_keys_eq!(info.key(), address, HiveError::BadTradeAccounts);
    if params.min_samples == 0 {
        return Ok(());
    }
    require!(!info.data_is_empty(), HiveError::InsufficientSamples);
    require_keys_eq!(*info.owner, ID, HiveError::BadTradeAccounts);
    let log = PriceLog::try_deserialize(&mut info.try_borrow_data()?.as_ref())?;
    require!(
        log.mint == mint && log.bump == bump && usize::from(log.count) <= PRICE_SAMPLES,
        HiveError::BadTradeAccounts
    );

    let mut fresh = [[0; 2]; PRICE_SAMPLES];
    let mut count = 0;
    for sample in &log.samples[..usize::from(log.count)] {
        // A sample from this same second (e.g. recorded earlier in the commit transaction) does not count.
        if (1..=params.sample_window).contains(&now.saturating_sub(sample.ts)) {
            fresh[count] = [sample.base, sample.quote];
            count += 1;
        }
    }
    require!(
        count >= usize::from(params.min_samples),
        HiveError::InsufficientSamples
    );
    let fresh = &mut fresh[..count];
    // Insertion sort by price (quote/base): at most 8 samples, and no std sort, whose
    // generic implementation exceeds the 4 KiB SBF stack frame.
    for i in 1..fresh.len() {
        let mut j = i;
        while j > 0
            && u128::from(fresh[j - 1][1]) * u128::from(fresh[j][0])
                > u128::from(fresh[j][1]) * u128::from(fresh[j - 1][0])
        {
            fresh.swap(j - 1, j);
            j -= 1;
        }
    }
    let upper = fresh[count / 2];
    if count % 2 == 1 {
        return check_price(live, upper, params.max_price_move_bps);
    }
    check_even_median(live, fresh[count / 2 - 1], upper, params.max_price_move_bps)
}

fn check_even_median(live: Reserves, lower: Reserves, upper: Reserves, max_move: u16) -> Result<()> {
    // Average the two central quote/base ratios. Cross-multiply the denominators and BPS
    // in two limbs so even full-size reserves can be compared without rounding.
    let product = |a: u64, b: u64, c: u64, factor: u64| {
        let ab = u128::from(a) * u128::from(b);
        let cf = u128::from(c) * u128::from(factor);
        let low = u128::from(ab as u64) * u128::from(cf as u64);
        let (middle, carry) = ((ab >> 64) * u128::from(cf as u64))
            .overflowing_add(u128::from(ab as u64) * (cf >> 64));
        let high = (ab >> 64) * (cf >> 64) + (u128::from(carry) << 64);
        let (low, carry) = low.overflowing_add(middle << 64);
        (high + (middle >> 64) + u128::from(carry), low)
    };
    let current = product(live[1], lower[0], upper[0], 2 * BPS);
    let factor = BPS + u64::from(max_move);
    let (a_high, a_low) = product(live[0], lower[1], upper[0], factor);
    let (b_high, b_low) = product(live[0], upper[1], lower[0], factor);
    let (low, carry) = a_low.overflowing_add(b_low);
    require!(
        current <= (a_high + b_high + u128::from(carry), low),
        HiveError::PriceMoved
    );
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Route {
    Curve,
    Swap,
}

impl Route {
    fn parse(cfg: &Config, program: Pubkey, data: &[u8]) -> Result<Self> {
        if program == PUMP_PROGRAM_ID
            && data.len() == 25
            && data.starts_with(&CURVE_BUY)
            && data[24] <= 1
        {
            Ok(Self::Curve)
        } else if program == PUMP_AMM_PROGRAM_ID
            && data.len() == 24
            && data.starts_with(&SWAP_BUY)
            && cfg.params.pumpswap_enabled
        {
            Ok(Self::Swap)
        } else {
            err!(HiveError::BadTradeRoute)
        }
    }

    #[inline(never)]
    fn validate(
        self,
        accounts: &[AccountInfo],
        curve: &AccountInfo,
        vault: &SystemAccount,
        base: &InterfaceAccount<TokenAccount>,
        quote: &InterfaceAccount<TokenAccount>,
    ) -> Result<Reserves> {
        let (count, user, mint, ata, program, venue) = match self {
            Self::Curve => (27, 13, 1, 14, 3, PUMP_PROGRAM_ID),
            Self::Swap => (17, 1, 3, 5, 9, PUMP_AMM_PROGRAM_ID),
        };
        require!(accounts.len() == count, HiveError::BadTradeAccounts);
        require!(
            accounts
                .iter()
                .enumerate()
                .all(|(i, a)| (a.key == vault.key) == (i == user))
                && accounts[count - 1].key() == venue,
            HiveError::BadTradeAccounts
        );
        let base_program = accounts[program].key();
        let quote_program = accounts[program + 1].key();
        require!(
            accounts[mint].key() == base.mint
                && accounts[mint + 1].key() == quote.mint
                && accounts[mint].owner == &base_program
                && accounts[mint + 1].owner == &quote_program
                && base.to_account_info().owner == &base_program
                && quote.to_account_info().owner == &quote_program
                && accounts[ata].key() == base.key()
                && accounts[ata + 1].key() == quote.key(),
            HiveError::BadVaultAccount
        );
        let (complete, reserves) = read_curve(curve, base.mint, quote.mint)?;
        require!(complete == (self == Self::Swap), HiveError::BadTradeRoute);
        match self {
            Self::Curve => {
                require_keys_eq!(accounts[10].key(), curve.key(), HiveError::BadCurveAccount);
                Ok(reserves)
            }
            Self::Swap => read_pool(
                &accounts[0],
                &accounts[7],
                &accounts[8],
                base.mint,
                quote.mint,
                [base_program, quote_program],
            ),
        }
    }

    // Only canonical Pump fee recipient ATAs created during this CPI qualify.
    // The balance check caps the allowance at rent for the initialized size per ATA.
    fn new_fee_atas<'a, 'info>(
        self,
        accounts: &'a [AccountInfo<'info>],
    ) -> [Option<&'a AccountInfo<'info>>; 2] {
        match self {
            Self::Swap => [None; 2],
            Self::Curve => [(6, 7), (8, 9)].map(|(recipient, ata)| {
                let account = &accounts[ata];
                (account.lamports() == 0
                    && is_vault_ata(
                        account.key,
                        accounts[recipient].key,
                        accounts[2].key,
                        accounts[4].key,
                    ))
                .then_some(account)
            }),
        }
    }
}

fn fee_ata_rent(
    accounts: [Option<&AccountInfo>; 2],
    program: &Pubkey,
    mint: Pubkey,
    rent: &Rent,
) -> Result<u64> {
    let mut allowed = 0;
    for (i, account) in accounts.iter().enumerate() {
        if let Some(account) = account {
            if account.owner != program
                || account.data_len() > 512
                || (i == 1 && accounts[0].map(|first| first.key) == Some(account.key))
            {
                continue;
            }
            let data = account.try_borrow_data()?;
            if let Ok(token) = StateWithExtensions::<spl_token_2022::state::Account>::unpack(&data) {
                if token.base.mint == mint {
                    allowed += account.lamports().min(rent.minimum_balance(data.len()));
                }
            }
        }
    }
    Ok(allowed)
}

fn check_price(live: Reserves, reference: Reserves, max_move: u16) -> Result<()> {
    require!(live[0] > 0 && live[1] > 0, HiveError::BadTradeAccounts);
    let current = u128::from(live[1]) * u128::from(reference[0]);
    let baseline = u128::from(live[0]) * u128::from(reference[1]);
    let bps = u128::from(BPS);
    let move_bps = u128::from(max_move);
    // Compute floor(baseline * move_bps / BPS) without overflowing the cross product.
    let headroom = baseline / bps * move_bps + baseline % bps * move_bps / bps;
    require!(
        current <= baseline.saturating_add(headroom),
        HiveError::PriceMoved
    );
    Ok(())
}

/// Moves a cycle's reference reserves by the vault's own fill, so the price-move guard measures only
/// movement made by others since commit (each own fill is already bounded by check_fill). Spent
/// includes venue fees, so the reference quote side is slightly overstated: conservative toward
/// accepting the vault's next buy by at most the fee rate.
fn advance_ref([base, quote]: Reserves, spent: u64, received: u64) -> Result<Reserves> {
    let base = base.checked_sub(received).ok_or(HiveError::BadTradeAccounts)?;
    let quote = quote.checked_add(spent).ok_or(HiveError::Overflow)?;
    require!(base > 0, HiveError::BadTradeAccounts);
    Ok([base, quote])
}

fn check_impact([_, quote]: Reserves, spent: u64, max_impact_bps: u16) -> Result<()> {
    require!(
        u128::from(spent) * u128::from(BPS) <= u128::from(quote) * u128::from(max_impact_bps),
        HiveError::PriceImpact
    );
    Ok(())
}

fn check_fill(
    [base, quote]: Reserves,
    spent: u64,
    received: u64,
    min: u64,
    slippage: u16,
) -> Result<()> {
    let base = u128::from(base);
    let quote = u128::from(quote);
    let ideal = base - base * quote / (quote + u128::from(spent));
    require!(ideal * u128::from(slippage) >= u128::from(BPS), HiveError::DustOrder);
    let floor = (ideal * u128::from(BPS - u64::from(slippage))).div_ceil(u128::from(BPS));
    require!(
        received > 0 && received >= min && u128::from(received) >= floor,
        HiveError::Slippage
    );
    Ok(())
}

fn total_sol(vault: &SystemAccount, wsol: &InterfaceAccount<TokenAccount>) -> u128 {
    u128::from(vault.lamports()) + u128::from(wsol.amount)
}

fn check_vault_rent(vault: &SystemAccount) -> Result<()> {
    require!(
        vault.lamports() >= Rent::get()?.minimum_balance(0),
        HiveError::OverBudget
    );
    Ok(())
}

fn wrap_for_buy(accounts: &BuyHive, lamports: u64) -> Result<()> {
    require!(
        lamports
            <= accounts
                .vault
                .lamports()
                .saturating_sub(Rent::get()?.minimum_balance(0)),
        HiveError::OverBudget
    );
    let seeds: &[&[u8]] = &[VAULT_SEED, &[accounts.config.vault_bump]];
    invoke_signed(
        &system_instruction::transfer(&accounts.vault.key(), &accounts.vault_wsol.key(), lamports),
        &[
            accounts.vault.to_account_info(),
            accounts.vault_wsol.to_account_info(),
            accounts.system_program.to_account_info(),
        ],
        &[seeds],
    )?;
    sync_wsol(&accounts.vault_wsol)
}

fn sync_wsol(wsol: &InterfaceAccount<TokenAccount>) -> Result<()> {
    let ix = anchor_spl::token::spl_token::instruction::sync_native(
        &anchor_spl::token::ID,
        &wsol.key(),
    )?;
    anchor_lang::solana_program::program::invoke(&ix, &[wsol.to_account_info()])?;
    Ok(())
}

fn forward<'info>(
    program: &UncheckedAccount<'info>,
    accounts: &[AccountInfo<'info>],
    vault: &SystemAccount<'info>,
    vault_bump: u8,
    data: Vec<u8>,
) -> Result<()> {
    let vault_key = vault.key();
    let metas: Vec<AccountMeta> = accounts
        .iter()
        .map(|a| AccountMeta {
            pubkey: a.key(),
            is_signer: a.key() == vault_key,
            is_writable: a.is_writable,
        })
        .collect();
    let ix = Instruction {
        program_id: program.key(),
        accounts: metas,
        data,
    };
    let seeds: &[&[u8]] = &[VAULT_SEED, &[vault_bump]];
    let mut infos = accounts.to_vec();
    infos.push(program.to_account_info());
    invoke_signed(&ix, &infos, &[seeds])?;
    Ok(())
}

fn burn_from_vault<'info>(
    token_program: &Interface<'info, TokenInterface>,
    mint: &InterfaceAccount<'info, Mint>,
    from: &InterfaceAccount<'info, TokenAccount>,
    vault: &SystemAccount<'info>,
    vault_bump: u8,
    amount: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[VAULT_SEED, &[vault_bump]];
    token_interface::burn(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            Burn {
                mint: mint.to_account_info(),
                from: from.to_account_info(),
                authority: vault.to_account_info(),
            },
            &[seeds],
        ),
        amount,
    )
}

fn is_vault_ata(account: &Pubkey, vault: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> bool {
    *account == get_associated_token_address_with_program_id(vault, mint, token_program)
}

// ---- state ----------------------------------------------------------------

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct Params {
    pub keeper: Pubkey,
    pub guardian: Pubkey,
    /// Share of each cycle that buys and burns $HIVE.
    pub hive_bps: u16,
    pub max_targets: u8,
    /// false: an empty target slot stays in the vault. true: it buys $HIVE.
    pub empty_slot_to_hive: bool,
    pub max_spend_per_cycle: u64,
    pub min_vault_lamports: u64,
    pub min_cycle_interval: i64,
    pub timelock_seconds: i64,
    pub cycle_timeout: i64,
    pub pumpswap_enabled: bool,
    pub max_slippage_bps: u16,
    pub max_price_move_bps: u16,
    pub blocklist: [Pubkey; 8],
    pub sample_spacing: i64,
    pub min_samples: u8,
    pub sample_window: i64,
    pub min_sol_liquidity: u64,
    pub min_hive_liquidity: u64,
    pub max_impact_bps: u16,
}

impl Params {
    pub fn validate(&self) -> Result<()> {
        require!(
            (1..=2_000).contains(&self.max_slippage_bps) && self.max_price_move_bps <= 5_000,
            HiveError::InvalidParams
        );
        require!(
            (1..=7 * MIN_TIMELOCK).contains(&self.sample_window)
                && (1..=self.sample_window).contains(&self.sample_spacing)
                && usize::from(self.min_samples) <= PRICE_SAMPLES
                // One spacing of slack beyond the minimum span, for keeper cadence and commit latency.
                && i64::from(self.min_samples) * self.sample_spacing <= self.sample_window
                && (1..=BPS).contains(&u64::from(self.max_impact_bps)),
            HiveError::InvalidParams
        );
        require!(self.hive_bps as u64 <= BPS, HiveError::InvalidParams);
        require!(
            self.max_targets as usize <= MAX_TARGETS,
            HiveError::InvalidParams
        );
        require!(
            self.timelock_seconds >= MIN_TIMELOCK,
            HiveError::InvalidParams
        );
        require!(self.min_cycle_interval >= 60, HiveError::InvalidParams);
        require!(self.cycle_timeout >= 600, HiveError::InvalidParams);
        require!(self.max_spend_per_cycle > 0, HiveError::InvalidParams);
        require!(self.keeper != Pubkey::default(), HiveError::InvalidParams);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    pub hive_mint: Pubkey,
    pub pump_program: Pubkey,
    pub pump_amm_program: Pubkey,
    pub paused: bool,
    pub params: Params,
    pub version: u32,
    pub cycle_count: u64,
    pub open_cycle: bool,
    pub last_cycle_ts: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct PendingConfig {
    pub params: Params,
    pub eta: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Cycle {
    pub id: u64,
    pub snapshot_hash: [u8; 32],
    pub targets: [Pubkey; MAX_TARGETS],
    pub target_count: u8,
    pub budget: u64,
    pub main_sol_budget: u64,
    pub slot_sol_budget: u64,
    pub sol_spent_main: u64,
    pub sol_spent_target: [u64; MAX_TARGETS],
    pub hive_to_burn: u64,
    pub hive_for_target: [u64; MAX_TARGETS],
    pub hive_burned: u64,
    pub child_bought: [u64; MAX_TARGETS],
    pub child_burned: [u64; MAX_TARGETS],
    pub started_at: i64,
    pub finalized: bool,
    pub bump: u8,
    pub hive_ref: [u64; 2],
    pub target_refs: [[u64; 2]; MAX_TARGETS],
    /// 0 = open, 1 = settled, 2 = abandoned.
    pub outcome: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace)]
pub struct PriceSample {
    pub ts: i64,
    pub base: u64,
    pub quote: u64,
}

#[account]
#[derive(InitSpace)]
pub struct PriceLog {
    pub mint: Pubkey,
    pub samples: [PriceSample; PRICE_SAMPLES],
    /// Index of the next write.
    pub head: u8,
    pub count: u8,
    pub bump: u8,
}

// ---- accounts -------------------------------------------------------------

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [VAULT_SEED], bump)]
    pub vault: SystemAccount<'info>,
    pub hive_mint: Box<InterfaceAccount<'info, Mint>>,
    pub program: Program<'info, crate::program::HiveVault>,
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout, has_one = admin @ HiveError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct ProposeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout, has_one = admin @ HiveError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + PendingConfig::INIT_SPACE, seeds = [PENDING_SEED], bump)]
    pub pending: Box<Account<'info, PendingConfig>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ApplyConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout, has_one = admin @ HiveError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, close = admin, seeds = [PENDING_SEED], bump = pending.bump, constraint = pending.to_account_info().data_len() == 8 + PendingConfig::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub pending: Box<Account<'info, PendingConfig>>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
#[instruction(mint: Pubkey)]
pub struct RecordPrice<'info> {
    #[account(mut, address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(address = config.hive_mint)]
    pub hive_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = keeper,
        space = 8 + PriceLog::INIT_SPACE,
        seeds = [PRICE_SEED, mint.as_ref()],
        bump
    )]
    pub price_log: Box<Account<'info, PriceLog>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CommitTargets<'info> {
    #[account(mut, address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        token::mint = config.hive_mint,
        token::authority = vault,
        constraint = is_vault_ata(&vault_hive.key(), &vault.key(), &config.hive_mint, vault_hive.to_account_info().owner) @ HiveError::BadVaultAccount
    )]
    pub vault_hive: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = keeper,
        space = 8 + Cycle::INIT_SPACE,
        seeds = [CYCLE_SEED, &config.cycle_count.to_le_bytes()],
        bump
    )]
    pub cycle: Box<Account<'info, Cycle>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UnwrapSol<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        mut,
        token::mint = NATIVE_MINT,
        token::authority = vault,
        token::token_program = token_program,
        constraint = is_vault_ata(&vault_wsol.key(), &vault.key(), &NATIVE_MINT, &token_program.key()) @ HiveError::BadVaultAccount
    )]
    pub vault_wsol: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, anchor_spl::token::Token>,
}

#[derive(Accounts)]
pub struct BuyHive<'info> {
    #[account(address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [CYCLE_SEED, &cycle.id.to_le_bytes()],
        bump = cycle.bump,
        constraint = !cycle.finalized @ HiveError::CycleClosed
    )]
    pub cycle: Box<Account<'info, Cycle>>,
    #[account(mut, seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        mut,
        token::mint = config.hive_mint,
        token::authority = vault,
        constraint = is_vault_ata(&vault_hive.key(), &vault.key(), &config.hive_mint, vault_hive.to_account_info().owner) @ HiveError::BadVaultAccount
    )]
    pub vault_hive: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = NATIVE_MINT,
        token::authority = vault,
        constraint = vault_wsol.to_account_info().owner == &anchor_spl::token::ID
            && is_vault_ata(&vault_wsol.key(), &vault.key(), &NATIVE_MINT, &anchor_spl::token::ID) @ HiveError::BadVaultAccount
    )]
    pub vault_wsol: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: canonical Pump curve, checked before forwarding.
    pub curve: UncheckedAccount<'info>,
    /// CHECK: pinned program and route checked before forwarding.
    #[account(constraint = trade_program.executable @ HiveError::BadTradeRoute)]
    pub trade_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// SPL Token: sync_native on the vault's wSOL account. Must be in the transaction even when the
    /// venue only uses Token-2022 (found on the devnet fork: MissingAccount).
    pub token_program: Program<'info, anchor_spl::token::Token>,
}

#[derive(Accounts)]
pub struct BuyTarget<'info> {
    #[account(address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [CYCLE_SEED, &cycle.id.to_le_bytes()],
        bump = cycle.bump,
        constraint = !cycle.finalized @ HiveError::CycleClosed
    )]
    pub cycle: Box<Account<'info, Cycle>>,
    #[account(mut, seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        mut,
        token::mint = config.hive_mint,
        token::authority = vault,
        constraint = is_vault_ata(&vault_hive.key(), &vault.key(), &config.hive_mint, vault_hive.to_account_info().owner) @ HiveError::BadVaultAccount
    )]
    pub vault_hive: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::authority = vault,
        constraint = is_vault_ata(&vault_child.key(), &vault.key(), &vault_child.mint, vault_child.to_account_info().owner) @ HiveError::BadVaultAccount
    )]
    pub vault_child: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = NATIVE_MINT,
        token::authority = vault,
        constraint = vault_wsol.to_account_info().owner == &anchor_spl::token::ID
            && is_vault_ata(&vault_wsol.key(), &vault.key(), &NATIVE_MINT, &anchor_spl::token::ID) @ HiveError::BadVaultAccount
    )]
    pub vault_wsol: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: canonical Pump curve, checked before forwarding.
    pub curve: UncheckedAccount<'info>,
    /// CHECK: pinned program and route checked before forwarding.
    #[account(constraint = trade_program.executable @ HiveError::BadTradeRoute)]
    pub trade_program: UncheckedAccount<'info>,
    /// SPL Token: sync_native on the vault's wSOL account.
    pub token_program: Program<'info, anchor_spl::token::Token>,
}

#[derive(Accounts)]
pub struct Reassign<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [CYCLE_SEED, &cycle.id.to_le_bytes()],
        bump = cycle.bump,
        constraint = !cycle.finalized @ HiveError::CycleClosed
    )]
    pub cycle: Box<Account<'info, Cycle>>,
}

#[derive(Accounts)]
pub struct BurnHive<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [CYCLE_SEED, &cycle.id.to_le_bytes()],
        bump = cycle.bump,
        constraint = !cycle.finalized @ HiveError::CycleClosed
    )]
    pub cycle: Box<Account<'info, Cycle>>,
    #[account(seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, address = config.hive_mint)]
    pub hive_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, token::mint = hive_mint, token::authority = vault, token::token_program = token_program,
        constraint = hive_mint.to_account_info().owner == &token_program.key()
            && is_vault_ata(&vault_hive.key(), &vault.key(), &hive_mint.key(), &token_program.key()) @ HiveError::BadVaultAccount
    )]
    pub vault_hive: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct BurnTarget<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [CYCLE_SEED, &cycle.id.to_le_bytes()],
        bump = cycle.bump,
        constraint = !cycle.finalized @ HiveError::CycleClosed
    )]
    pub cycle: Box<Account<'info, Cycle>>,
    #[account(seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut)]
    pub child_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, token::mint = child_mint, token::authority = vault, token::token_program = token_program,
        constraint = child_mint.to_account_info().owner == &token_program.key()
            && is_vault_ata(&vault_child.key(), &vault.key(), &child_mint.key(), &token_program.key()) @ HiveError::BadVaultAccount
    )]
    pub vault_child: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct Finalize<'info> {
    pub caller: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.to_account_info().data_len() == 8 + Config::INIT_SPACE @ HiveError::UnsupportedLayout)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [CYCLE_SEED, &cycle.id.to_le_bytes()],
        bump = cycle.bump,
        constraint = !cycle.finalized @ HiveError::CycleClosed
    )]
    pub cycle: Box<Account<'info, Cycle>>,
}

// ---- events and errors ----------------------------------------------------

#[event]
pub struct CycleCommitted {
    pub id: u64,
    pub snapshot_hash: [u8; 32],
    pub targets: [Pubkey; MAX_TARGETS],
    pub budget: u64,
}
#[event]
pub struct BuyExecuted {
    pub cycle: u64,
    pub leg: u8,
    pub mint: Pubkey,
    pub spent: u64,
    pub received: u64,
}
#[event]
pub struct Burned {
    pub cycle: u64,
    pub mint: Pubkey,
    pub amount: u64,
}
#[event]
pub struct CycleFinalized {
    pub id: u64,
    pub sol_spent: u64,
    pub hive_burned: u64,
}
#[event]
pub struct CycleAbandoned {
    pub id: u64,
    pub hive_unburned: u64,
    pub child_unburned: [u64; MAX_TARGETS],
}
#[event]
pub struct ConfigProposed {
    pub eta: i64,
}
#[event]
pub struct ConfigApplied {
    pub version: u32,
}
#[event]
pub struct PauseSet {
    pub paused: bool,
    pub by: Pubkey,
}

#[error_code]
pub enum HiveError {
    #[msg("Signer is not allowed to do this")]
    Unauthorized,
    #[msg("Protocol is paused")]
    Paused,
    #[msg("A cycle is already open")]
    CycleOpen,
    #[msg("Cycle is already finalized")]
    CycleClosed,
    #[msg("Minimum interval between cycles has not passed")]
    TooSoon,
    #[msg("Vault balance is below the cycle minimum")]
    BelowMinimum,
    #[msg("More targets than the config allows")]
    TooManyTargets,
    #[msg("Target is not valid for this cycle")]
    InvalidTarget,
    #[msg("Account is not the target's pump bonding curve")]
    BadCurveAccount,
    #[msg("Target is not a depth-1, non-mayhem coin quoted in the main token")]
    NotHivePaired,
    #[msg("Token account is not the vault's associated account")]
    BadVaultAccount,
    #[msg("Unsupported trade route or instruction data")]
    BadTradeRoute,
    #[msg("Invalid forwarded or market accounts")]
    BadTradeAccounts,
    #[msg("The signer is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("The mint has an unsupported authority or extension")]
    UnsafeMint,
    #[msg("Market price moved above the committed limit")]
    PriceMoved,
    #[msg("Cycle timeout has not elapsed")]
    CycleActive,
    #[msg("Spend exceeds the committed budget")]
    OverBudget,
    #[msg("Received less than the minimum")]
    Slippage,
    #[msg("A vault balance decreased when it should have increased")]
    BalanceWentDown,
    #[msg("Nothing to burn")]
    NothingToBurn,
    #[msg("Burn did not remove the expected amount")]
    BurnMismatch,
    #[msg("Bought tokens are still unburned")]
    UnburnedTokens,
    #[msg("Config change is still in its timelock")]
    TimelockActive,
    #[msg("Parameters are out of range")]
    InvalidParams,
    #[msg("Unsupported account layout")]
    UnsupportedLayout,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Order output is too small for the configured slippage tolerance")]
    DustOrder,
    #[msg("Market has too few recent price samples")]
    InsufficientSamples,
    #[msg("Effective quote reserve is below the liquidity minimum")]
    LowLiquidity,
    #[msg("Buy spend exceeds the permitted share of the effective quote reserve")]
    PriceImpact,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(hive_bps: u16, to_hive: bool) -> Params {
        Params {
            keeper: Pubkey::new_unique(),
            guardian: Pubkey::new_unique(),
            hive_bps,
            max_targets: 3,
            empty_slot_to_hive: to_hive,
            max_spend_per_cycle: 1,
            min_vault_lamports: 0,
            min_cycle_interval: 60,
            timelock_seconds: MIN_TIMELOCK,
            cycle_timeout: 600,
            pumpswap_enabled: true,
            max_slippage_bps: 2_000,
            max_price_move_bps: 5_000,
            blocklist: [Pubkey::default(); 8],
            sample_spacing: 10,
            min_samples: 0,
            sample_window: 60,
            min_sol_liquidity: 0,
            min_hive_liquidity: 0,
            max_impact_bps: 10_000,
        }
    }

    #[test]
    fn fee_ata_rent_only_counts_bounded_hive_token_accounts() {
        use spl_token_2022::extension::{
            immutable_owner::ImmutableOwner, BaseStateWithExtensionsMut, StateWithExtensionsMut,
        };

        let mint = Pubkey::new_unique();
        let address = Pubkey::new_unique();
        let program = spl_token_2022::ID;
        let rent = Rent::default();
        for (size, token_mint, allowed) in [
            (170, mint, true),
            (600, mint, false),
            (170, Pubkey::new_unique(), false),
        ] {
            let mut data = vec![0; size];
            let mut token =
                StateWithExtensionsMut::<spl_token_2022::state::Account>::unpack_uninitialized(
                    &mut data,
                )
                .unwrap();
            token.init_extension::<ImmutableOwner>(false).unwrap();
            token.base.mint = token_mint;
            token.base.state = spl_token_2022::state::AccountState::Initialized;
            token.init_account_type().unwrap();
            token.pack_base();
            let mut lamports = rent.minimum_balance(size);
            let expected = if allowed { lamports } else { 0 };
            let info = AccountInfo::new(
                &address, false, true, &mut lamports, &mut data, &program, false, 0,
            );
            assert_eq!(fee_ata_rent([Some(&info), None], &program, mint, &rent).unwrap(), expected);
        }
    }

    #[test]
    fn even_median_handles_full_width_reserves() {
        let max = u64::MAX;
        assert!(check_even_median([max, max], [max, max], [max, max], 0).is_ok());
        assert!(check_even_median([max - 1, max], [max, max], [max, max], 0).is_err());
    }

    /// Genesis launches two paired coins (BEE, HONEY): the third top-3 slot is empty.
    #[test]
    fn split_with_two_targets_leaves_the_third_slot_unspent_or_sends_it_to_hive() {
        // Default policy (empty_slot_to_hive = false): $HIVE 50%, each coin 1/6, the other 1/6 stays in the vault.
        let (main, slot) = split(6_000, &params(5_000, false), 2).unwrap();
        assert_eq!((main, slot), (3_000, 1_000));
        assert_eq!(6_000 - (main + slot * 2), 1_000);
        // empty_slot_to_hive = true: the empty slot's share goes to $HIVE (2/3 in total).
        let (main, slot) = split(6_000, &params(5_000, true), 2).unwrap();
        assert_eq!((main, slot), (4_000, 1_000));
        assert_eq!(main + slot * 2, 6_000);
    }

    #[test]
    fn split_matches_offchain_allocation() {
        assert_eq!(
            split(6_000, &params(5_000, false), 3).unwrap(),
            (3_000, 1_000)
        );
        assert_eq!(
            split(6_000, &params(5_000, false), 1).unwrap(),
            (3_000, 1_000)
        );
        assert_eq!(
            split(6_000, &params(5_000, true), 1).unwrap(),
            (5_000, 1_000)
        );
        assert_eq!(split(7, &params(5_000, false), 3).unwrap(), (4, 1)); // 3 base + 1 dust
    }

    #[test]
    fn split_never_exceeds_total_at_boundaries() {
        for total in [0u64, 1, 2, 999, u64::MAX] {
            for bps in [0u16, 1, 5_000, 9_999, 10_000] {
                for n in 0..=3usize {
                    for to_hive in [false, true] {
                        let (main, slot) = split(total, &params(bps, to_hive), n).unwrap();
                        let used = main as u128 + slot as u128 * n as u128;
                        assert!(used <= total as u128);
                    }
                }
            }
        }
    }

    #[test]
    fn sampling_and_impact_params_validation() {
        let mut p = params(5_000, false);
        p.min_samples = 9;
        assert!(p.validate().is_err());
        p.min_samples = 8;
        assert!(p.validate().is_err());
        // 8 samples 10 s apart need 70 s plus one spacing of slack.
        p.sample_window = 70;
        assert!(p.validate().is_err());
        p.sample_window = 80;
        assert!(p.validate().is_ok());
        p.sample_spacing = 0;
        assert!(p.validate().is_err());
        p.sample_spacing = 10;
        p.max_impact_bps = 10_001;
        assert!(p.validate().is_err());
    }

    #[test]
    fn params_validation() {
        assert!(params(5_000, false).validate().is_ok());
        assert!(params(10_001, false).validate().is_err());
        let mut p = params(5_000, false);
        p.timelock_seconds = MIN_TIMELOCK - 1;
        assert!(p.validate().is_err());
        let mut p = params(5_000, false);
        p.max_targets = 4;
        assert!(p.validate().is_err());
        let mut p = params(5_000, false);
        p.max_slippage_bps = 0; // every fill would fail DustOrder
        assert!(p.validate().is_err());
        let mut p = params(5_000, false);
        p.max_slippage_bps = 2_001;
        assert!(p.validate().is_err());
        p.max_slippage_bps = 2_000;
        p.max_price_move_bps = 5_001;
        assert!(p.validate().is_err());
    }
}
