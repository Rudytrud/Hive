//! hive-vault: program-controlled treasury for the Hive flywheel.
//!
//! The vault only ever does three things with value: buy $HIVE, buy a target
//! that was committed on-chain before any buy, and burn what it bought.
//! There is no withdraw instruction. See docs/SECURITY.md for trust assumptions.
//!
//! NOT AUDITED. Do not hold real funds until an independent review is done.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    system_instruction,
};
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{self, Burn, CloseAccount, Mint, SyncNative, TokenAccount, TokenInterface};

declare_id!("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS"); // placeholder, replaced at deploy

// Accounts are boxed (heap) throughout: unboxed, BuyHive and BuyTarget overflowed the 4 KB
// SBF stack frame and crashed with an access violation (found by tests/vault.rs).

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"sol_vault";
pub const PENDING_SEED: &[u8] = b"pending_config";
pub const CYCLE_SEED: &[u8] = b"cycle";
pub const BONDING_CURVE_SEED: &[u8] = b"bonding-curve";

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

    pub fn initialize(ctx: Context<Initialize>, params: Params, pump_program: Pubkey, pump_amm_program: Pubkey) -> Result<()> {
        params.validate()?;
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.pending_admin = Pubkey::default();
        c.hive_mint = ctx.accounts.hive_mint.key();
        c.pump_program = pump_program;
        c.pump_amm_program = pump_amm_program;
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
        p.eta = now.checked_add(ctx.accounts.config.params.timelock_seconds).ok_or(HiveError::Overflow)?;
        p.bump = ctx.bumps.pending;
        emit!(ConfigProposed { eta: p.eta });
        Ok(())
    }

    pub fn apply_config(ctx: Context<ApplyConfig>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= ctx.accounts.pending.eta, HiveError::TimelockActive);
        require!(!ctx.accounts.config.open_cycle, HiveError::CycleOpen);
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
            require!(who == c.admin || who == c.params.guardian, HiveError::Unauthorized);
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
        require!(c.pending_admin != Pubkey::default(), HiveError::Unauthorized);
        require_keys_eq!(ctx.accounts.new_admin.key(), c.pending_admin, HiveError::Unauthorized);
        c.admin = c.pending_admin;
        c.pending_admin = Pubkey::default();
        Ok(())
    }

    // ---- cycle ------------------------------------------------------------

    /// Opens a cycle and fixes its targets and budgets before any buy.
    /// remaining_accounts: one pump bonding-curve account per target, in order.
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
        require!(ctx.remaining_accounts.len() == targets.len(), HiveError::BadCurveAccount);

        let mut fixed = [Pubkey::default(); MAX_TARGETS];
        for (i, mint) in targets.iter().enumerate() {
            require!(*mint != cfg.hive_mint && *mint != Pubkey::default(), HiveError::InvalidTarget);
            require!(!targets[..i].contains(mint), HiveError::InvalidTarget);
            require!(!cfg.params.blocklist.contains(mint), HiveError::InvalidTarget);
            verify_paired_curve(&ctx.remaining_accounts[i], mint, &cfg.hive_mint, &cfg.pump_program)?;
            fixed[i] = *mint;
        }

        // SOL budget: what the vault holds above rent, capped per cycle.
        let rent_floor = Rent::get()?.minimum_balance(0);
        let available = ctx.accounts.vault.lamports().saturating_sub(rent_floor);
        require!(available >= cfg.params.min_vault_lamports, HiveError::BelowMinimum);
        let budget = available.min(cfg.params.max_spend_per_cycle);
        let (main_sol, slot_sol) = split(budget, &cfg.params, targets.len())?;

        // $HIVE that arrived as fee share from paired coins follows the same split.
        let (main_hive, slot_hive) = split(ctx.accounts.vault_hive.amount, &cfg.params, targets.len())?;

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
        cy.bump = ctx.bumps.cycle;

        let cfg = &mut ctx.accounts.config;
        cfg.open_cycle = true;
        cfg.cycle_count = cfg.cycle_count.checked_add(1).ok_or(HiveError::Overflow)?;
        emit!(CycleCommitted { id: cy.id, snapshot_hash, targets: fixed, budget });
        Ok(())
    }

    /// Moves vault SOL into the vault's own wSOL account (needed for PumpSwap buys).
    /// Total vault SOL is unchanged, so this spends no budget.
    pub fn wrap_sol(ctx: Context<WrapSol>, lamports: u64) -> Result<()> {
        require!(!ctx.accounts.config.paused, HiveError::Paused);
        let seeds: &[&[u8]] = &[VAULT_SEED, &[ctx.accounts.config.vault_bump]];
        invoke_signed(
            &system_instruction::transfer(&ctx.accounts.vault.key(), &ctx.accounts.vault_wsol.key(), lamports),
            &[
                ctx.accounts.vault.to_account_info(),
                ctx.accounts.vault_wsol.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[seeds],
        )?;
        token_interface::sync_native(CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            SyncNative { account: ctx.accounts.vault_wsol.to_account_info() },
        ))
    }

    /// Closes the vault's wSOL account back into the vault. Permissionless: SOL only moves home.
    pub fn unwrap_sol(ctx: Context<WrapSol>) -> Result<()> {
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
    /// remaining_accounts are forwarded to the trade program unchanged.
    pub fn buy_hive<'info>(
        ctx: Context<'_, '_, 'info, 'info, BuyHive<'info>>,
        leg: u8,
        max_sol: u64,
        min_hive_out: u64,
        data: Vec<u8>,
    ) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, HiveError::Paused);
        check_trade_program(cfg, &ctx.accounts.trade_program.key(), &data)?;
        let cy = &ctx.accounts.cycle;
        let remaining_budget = if leg == MAIN_LEG {
            cy.main_sol_budget.saturating_sub(cy.sol_spent_main)
        } else {
            require!((leg as usize) < cy.target_count as usize, HiveError::InvalidTarget);
            cy.slot_sol_budget.saturating_sub(cy.sol_spent_target[leg as usize])
        };
        require!(max_sol <= remaining_budget, HiveError::OverBudget);

        let sol_before = total_sol(&ctx.accounts.vault, &ctx.accounts.vault_wsol);
        let hive_before = ctx.accounts.vault_hive.amount;
        forward(&ctx.accounts.trade_program, ctx.remaining_accounts, &ctx.accounts.vault, cfg.vault_bump, data)?;
        ctx.accounts.vault_hive.reload()?;
        if let Some(w) = ctx.accounts.vault_wsol.as_mut() {
            w.reload()?;
        }
        let sol_after = total_sol(&ctx.accounts.vault, &ctx.accounts.vault_wsol);
        let spent = sol_before.saturating_sub(sol_after);
        let received = ctx.accounts.vault_hive.amount.checked_sub(hive_before).ok_or(HiveError::BalanceWentDown)?;
        require!(spent <= max_sol, HiveError::OverBudget);
        require!(received > 0 && received >= min_hive_out, HiveError::Slippage);

        let cy = &mut ctx.accounts.cycle;
        if leg == MAIN_LEG {
            cy.sol_spent_main = cy.sol_spent_main.checked_add(spent).ok_or(HiveError::Overflow)?;
            cy.hive_to_burn = cy.hive_to_burn.checked_add(received).ok_or(HiveError::Overflow)?;
        } else {
            let i = leg as usize;
            cy.sol_spent_target[i] = cy.sol_spent_target[i].checked_add(spent).ok_or(HiveError::Overflow)?;
            cy.hive_for_target[i] = cy.hive_for_target[i].checked_add(received).ok_or(HiveError::Overflow)?;
        }
        emit!(BuyExecuted { cycle: cy.id, leg, mint: ctx.accounts.config.hive_mint, spent, received });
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
        check_trade_program(cfg, &ctx.accounts.trade_program.key(), &data)?;
        let i = index as usize;
        let cy = &ctx.accounts.cycle;
        require!(i < cy.target_count as usize, HiveError::InvalidTarget);
        // The committed mint cannot be swapped for another at execution time.
        require_keys_eq!(ctx.accounts.vault_child.mint, cy.targets[i], HiveError::InvalidTarget);
        require!(max_hive_in <= cy.hive_for_target[i], HiveError::OverBudget);
        require!(
            max_sol <= cy.slot_sol_budget.saturating_sub(cy.sol_spent_target[i]),
            HiveError::OverBudget
        );

        let sol_before = ctx.accounts.vault.lamports();
        let hive_before = ctx.accounts.vault_hive.amount;
        let child_before = ctx.accounts.vault_child.amount;
        forward(&ctx.accounts.trade_program, ctx.remaining_accounts, &ctx.accounts.vault, cfg.vault_bump, data)?;
        ctx.accounts.vault_hive.reload()?;
        ctx.accounts.vault_child.reload()?;
        let sol_spent = sol_before.saturating_sub(ctx.accounts.vault.lamports());
        let hive_spent = hive_before.saturating_sub(ctx.accounts.vault_hive.amount);
        let received = ctx.accounts.vault_child.amount.checked_sub(child_before).ok_or(HiveError::BalanceWentDown)?;
        require!(hive_spent <= max_hive_in && sol_spent <= max_sol, HiveError::OverBudget);
        require!(received > 0 && received >= min_out, HiveError::Slippage);

        let cy = &mut ctx.accounts.cycle;
        cy.hive_for_target[i] = cy.hive_for_target[i].checked_sub(hive_spent).ok_or(HiveError::Overflow)?;
        cy.sol_spent_target[i] = cy.sol_spent_target[i].checked_add(sol_spent).ok_or(HiveError::Overflow)?;
        cy.child_bought[i] = cy.child_bought[i].checked_add(received).ok_or(HiveError::Overflow)?;
        emit!(BuyExecuted { cycle: cy.id, leg: index, mint: cy.targets[i], spent: hive_spent, received });
        Ok(())
    }

    /// If a target cannot be bought, its earmarked $HIVE is burned instead.
    /// Keeper any time; anyone after the cycle timeout. It can only increase burns.
    pub fn reassign_to_burn(ctx: Context<Reassign>, index: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &ctx.accounts.config;
        let cy = &mut ctx.accounts.cycle;
        let timed_out = now.saturating_sub(cy.started_at) >= cfg.params.cycle_timeout;
        require!(ctx.accounts.caller.key() == cfg.params.keeper || timed_out, HiveError::Unauthorized);
        let i = index as usize;
        require!(i < MAX_TARGETS, HiveError::InvalidTarget);
        cy.hive_to_burn = cy.hive_to_burn.checked_add(cy.hive_for_target[i]).ok_or(HiveError::Overflow)?;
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
        require!(before.checked_sub(ctx.accounts.vault_hive.amount) == Some(amount), HiveError::BurnMismatch);
        let cy = &mut ctx.accounts.cycle;
        cy.hive_to_burn = 0;
        cy.hive_burned = cy.hive_burned.checked_add(amount).ok_or(HiveError::Overflow)?;
        emit!(Burned { cycle: cy.id, mint: ctx.accounts.hive_mint.key(), amount });
        Ok(())
    }

    /// Burns everything the vault holds of committed target `index`. Permissionless.
    pub fn burn_target(ctx: Context<BurnTarget>, index: u8) -> Result<()> {
        let i = index as usize;
        require!(i < ctx.accounts.cycle.target_count as usize, HiveError::InvalidTarget);
        require_keys_eq!(ctx.accounts.child_mint.key(), ctx.accounts.cycle.targets[i], HiveError::InvalidTarget);
        let amount = ctx.accounts.vault_child.amount;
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
        require!(ctx.accounts.vault_child.amount == 0, HiveError::BurnMismatch);
        let cy = &mut ctx.accounts.cycle;
        cy.child_burned[i] = cy.child_burned[i].checked_add(amount).ok_or(HiveError::Overflow)?;
        emit!(Burned { cycle: cy.id, mint: ctx.accounts.child_mint.key(), amount });
        Ok(())
    }

    /// Closes the cycle once nothing bought is left unburned. Permissionless.
    pub fn finalize_cycle(ctx: Context<Finalize>) -> Result<()> {
        let cy = &mut ctx.accounts.cycle;
        require!(cy.hive_to_burn == 0, HiveError::UnburnedTokens);
        for i in 0..MAX_TARGETS {
            require!(cy.hive_for_target[i] == 0, HiveError::UnburnedTokens);
            require!(cy.child_burned[i] >= cy.child_bought[i], HiveError::UnburnedTokens);
        }
        cy.finalized = true;
        let cfg = &mut ctx.accounts.config;
        cfg.open_cycle = false;
        cfg.last_cycle_ts = Clock::get()?.unix_timestamp;
        emit!(CycleFinalized {
            id: cy.id,
            sol_spent: cy.sol_spent_main.saturating_add(cy.sol_spent_target.iter().sum()),
            hive_burned: cy.hive_burned,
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

fn verify_paired_curve(curve: &AccountInfo, mint: &Pubkey, hive_mint: &Pubkey, pump_program: &Pubkey) -> Result<()> {
    let (expected, _) = Pubkey::find_program_address(&[BONDING_CURVE_SEED, mint.as_ref()], pump_program);
    require_keys_eq!(curve.key(), expected, HiveError::BadCurveAccount);
    require_keys_eq!(*curve.owner, *pump_program, HiveError::BadCurveAccount);
    let data = curve.try_borrow_data()?;
    require!(data.len() >= CURVE_MIN_LEN, HiveError::NotHivePaired);
    require!(
        &data[CURVE_QUOTE_MINT_OFFSET..CURVE_QUOTE_MINT_OFFSET + 32] == hive_mint.as_ref(),
        HiveError::NotHivePaired
    );
    require!(data[CURVE_MAYHEM_OFFSET] == 0, HiveError::NotHivePaired);
    require!(data[CURVE_DEPTH_OFFSET] == 1, HiveError::NotHivePaired);
    Ok(())
}

fn check_trade_program(cfg: &Config, program: &Pubkey, data: &[u8]) -> Result<()> {
    require!(*program == cfg.pump_program || *program == cfg.pump_amm_program, HiveError::BadTradeProgram);
    require!(data.len() >= 8, HiveError::BadTradeInstruction);
    let disc = u64::from_le_bytes(data[..8].try_into().unwrap());
    require!(disc != 0 && cfg.params.allowed_buy_ix.contains(&disc), HiveError::BadTradeInstruction);
    Ok(())
}

fn total_sol<'info>(vault: &SystemAccount<'info>, wsol: &Option<Box<InterfaceAccount<'info, TokenAccount>>>) -> u64 {
    vault.lamports().saturating_add(wsol.as_ref().map(|w| w.amount).unwrap_or(0))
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
        .map(|a| AccountMeta { pubkey: a.key(), is_signer: a.is_signer || a.key() == vault_key, is_writable: a.is_writable })
        .collect();
    let ix = Instruction { program_id: program.key(), accounts: metas, data };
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
            Burn { mint: mint.to_account_info(), from: from.to_account_info(), authority: vault.to_account_info() },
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
    /// Anchor discriminators (little-endian u64) of the buy instructions the vault may call.
    pub allowed_buy_ix: [u64; 8],
    pub blocklist: [Pubkey; 8],
}

impl Params {
    pub fn validate(&self) -> Result<()> {
        require!(self.hive_bps as u64 <= BPS, HiveError::InvalidParams);
        require!(self.max_targets as usize <= MAX_TARGETS, HiveError::InvalidParams);
        require!(self.timelock_seconds >= MIN_TIMELOCK, HiveError::InvalidParams);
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
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ HiveError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct ProposeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ HiveError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + PendingConfig::INIT_SPACE, seeds = [PENDING_SEED], bump)]
    pub pending: Box<Account<'info, PendingConfig>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ApplyConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ HiveError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, close = admin, seeds = [PENDING_SEED], bump = pending.bump)]
    pub pending: Box<Account<'info, PendingConfig>>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct CommitTargets<'info> {
    #[account(mut, address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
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
pub struct WrapSol<'info> {
    #[account(address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [VAULT_SEED], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        mut,
        token::mint = anchor_spl::token::spl_token::native_mint::ID,
        token::authority = vault
    )]
    pub vault_wsol: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BuyHive<'info> {
    #[account(address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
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
        token::mint = anchor_spl::token::spl_token::native_mint::ID,
        token::authority = vault
    )]
    pub vault_wsol: Option<Box<InterfaceAccount<'info, TokenAccount>>>,
    /// CHECK: must equal one of the two trade programs stored in config; checked in the handler.
    pub trade_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct BuyTarget<'info> {
    #[account(address = config.params.keeper @ HiveError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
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
    /// CHECK: must equal one of the two trade programs stored in config; checked in the handler.
    pub trade_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Reassign<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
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
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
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
    #[account(mut, token::mint = hive_mint, token::authority = vault)]
    pub vault_hive: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct BurnTarget<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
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
    #[account(mut, token::mint = child_mint, token::authority = vault)]
    pub vault_child: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct Finalize<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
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
    #[msg("Trade program is not Pump or PumpSwap")]
    BadTradeProgram,
    #[msg("Instruction is not an allowed buy")]
    BadTradeInstruction,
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
    #[msg("Arithmetic overflow")]
    Overflow,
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
            allowed_buy_ix: [0; 8],
            blocklist: [Pubkey::default(); 8],
        }
    }

    #[test]
    fn split_matches_offchain_allocation() {
        assert_eq!(split(6_000, &params(5_000, false), 3).unwrap(), (3_000, 1_000));
        assert_eq!(split(6_000, &params(5_000, false), 1).unwrap(), (3_000, 1_000));
        assert_eq!(split(6_000, &params(5_000, true), 1).unwrap(), (5_000, 1_000));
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
    fn params_validation() {
        assert!(params(5_000, false).validate().is_ok());
        assert!(params(10_001, false).validate().is_err());
        let mut p = params(5_000, false);
        p.timelock_seconds = MIN_TIMELOCK - 1;
        assert!(p.validate().is_err());
        let mut p = params(5_000, false);
        p.max_targets = 4;
        assert!(p.validate().is_err());
    }
}
