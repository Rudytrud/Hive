//! End-to-end tests of the compiled hive-vault program, run inside LiteSVM (an in-process
//! Solana runtime). Pump is replaced by `tests/programs/mock-pump`, loaded at Pump's real
//! address, so the vault's guarded buy CPI runs for real against a program that moves real
//! lamports and tokens. What this does NOT cover: Pump's own pricing, fee and account rules.
//!
//! Build first: `anchor build` and `cargo-build-sbf --manifest-path tests/programs/mock-pump/Cargo.toml`.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::Instruction, program_option::COption, program_pack::Pack, system_program,
};
use anchor_lang::{InstructionData, ToAccountMetas};
use anchor_spl::associated_token::get_associated_token_address;
use anchor_spl::token::spl_token;
use hive_vault::{accounts as acc, instruction as ix, Cycle, HiveError, Params, MAIN_LEG};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

const PUMP: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const PUMP_AMM: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
/// Anchor discriminator of Pump's `buy` (sha256("global:buy")[..8]).
const PUMP_BUY: [u8; 8] = [102, 6, 61, 18, 1, 218, 235, 234];
const SOL: u64 = 1_000_000_000;
const DAY: i64 = 86_400;

fn root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    keeper: Keypair,
    guardian: Keypair,
    hive: Pubkey,
    config: Pubkey,
    vault: Pubkey,
    vault_hive: Pubkey,
    pool: Pubkey,
    pool_hive: Pubkey,
    mint_auth: Pubkey,
    children: Vec<Pubkey>,
}

fn put_mint(svm: &mut LiteSVM, mint: Pubkey, authority: Pubkey) {
    let mut data = vec![0u8; spl_token::state::Mint::LEN];
    spl_token::state::Mint { mint_authority: COption::Some(authority), supply: 0, decimals: 6, is_initialized: true, freeze_authority: COption::None }
        .pack_into_slice(&mut data);
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(mint, Account { lamports, data, owner: spl_token::ID, executable: false, rent_epoch: 0 }).unwrap();
}

fn put_token_account(svm: &mut LiteSVM, address: Pubkey, mint: Pubkey, owner: Pubkey) {
    let mut data = vec![0u8; spl_token::state::Account::LEN];
    spl_token::state::Account { mint, owner, amount: 0, delegate: COption::None, state: spl_token::state::AccountState::Initialized, is_native: COption::None, delegated_amount: 0, close_authority: COption::None }
        .pack_into_slice(&mut data);
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(address, Account { lamports, data, owner: spl_token::ID, executable: false, rent_epoch: 0 }).unwrap();
}

/// A Pump bonding curve as the vault reads it: quote mint at 83, mayhem flag at 81, depth at 141.
fn put_curve(svm: &mut LiteSVM, mint: Pubkey, quote: Pubkey, depth: u8) -> Pubkey {
    let address = pda(&[b"bonding-curve", mint.as_ref()], &PUMP);
    let mut data = vec![0u8; 150];
    data[83..115].copy_from_slice(quote.as_ref());
    data[141] = depth;
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(address, Account { lamports, data, owner: PUMP, executable: false, rent_epoch: 0 }).unwrap();
    address
}

fn params(keeper: Pubkey, guardian: Pubkey) -> Params {
    let mut allowed = [0u64; 8];
    allowed[0] = u64::from_le_bytes(PUMP_BUY);
    Params {
        keeper,
        guardian,
        hive_bps: 5_000,
        max_targets: 3,
        empty_slot_to_hive: false,
        max_spend_per_cycle: 10 * SOL,
        min_vault_lamports: SOL / 10,
        min_cycle_interval: 60,
        timelock_seconds: DAY,
        cycle_timeout: 600,
        allowed_buy_ix: allowed,
        blocklist: [Pubkey::default(); 8],
    }
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        // LiteSVM's clock starts at 0; use a real-world time so cycle-interval maths matches a live network.
        let mut clock: Clock = svm.get_sysvar();
        clock.unix_timestamp = 1_765_000_000;
        svm.set_sysvar(&clock);
        svm.add_program_from_file(hive_vault::ID, root().join("target/deploy/hive_vault.so")).expect("run anchor build first");
        svm.add_program_from_file(PUMP, root().join("tests/programs/mock-pump/target/deploy/mock_pump.so")).expect("build mock-pump first");
        let (admin, keeper, guardian) = (Keypair::new(), Keypair::new(), Keypair::new());
        for k in [&admin, &keeper, &guardian] {
            svm.airdrop(&k.pubkey(), 10 * SOL).unwrap();
        }
        let mint_auth = pda(&[b"mint-auth"], &PUMP);
        let hive = Pubkey::new_unique();
        put_mint(&mut svm, hive, mint_auth);
        let config = pda(&[b"config"], &hive_vault::ID);
        let vault = pda(&[b"sol_vault"], &hive_vault::ID);
        let vault_hive = get_associated_token_address(&vault, &hive);
        put_token_account(&mut svm, vault_hive, hive, vault);
        let pool = Pubkey::new_unique();
        svm.airdrop(&pool, SOL).unwrap();
        let pool_hive = Pubkey::new_unique();
        put_token_account(&mut svm, pool_hive, hive, pool);
        let mut children = vec![];
        for _ in 0..3 {
            let m = Pubkey::new_unique();
            put_mint(&mut svm, m, mint_auth);
            put_curve(&mut svm, m, hive, 1);
            put_token_account(&mut svm, get_associated_token_address(&vault, &m), m, vault);
            children.push(m);
        }
        let mut env = Env { svm, admin, keeper, guardian, hive, config, vault, vault_hive, pool, pool_hive, mint_auth, children };
        let p = params(env.keeper.pubkey(), env.guardian.pubkey());
        let a = acc::Initialize { admin: env.admin.pubkey(), config, vault, hive_mint: hive, system_program: system_program::ID };
        env.send(&env.admin.insecure_clone(), a.to_account_metas(None), ix::Initialize { params: p, pump_program: PUMP, pump_amm_program: PUMP_AMM }.data(), vec![]).unwrap();
        env
    }

    fn send(&mut self, signer: &Keypair, mut metas: Vec<AccountMeta>, data: Vec<u8>, extra: Vec<AccountMeta>) -> std::result::Result<(), String> {
        metas.extend(extra);
        let i = Instruction { program_id: hive_vault::ID, accounts: metas, data };
        self.svm.expire_blockhash();
        let tx = Transaction::new_signed_with_payer(&[i], Some(&signer.pubkey()), &[signer], self.svm.latest_blockhash());
        self.svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?} | {}", e.err, e.meta.logs.join("\n")))
    }

    fn warp(&mut self, seconds: i64) {
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp += seconds;
        c.slot += 1;
        self.svm.set_sysvar(&c);
    }

    fn cycle_pda(&self, id: u64) -> Pubkey {
        pda(&[b"cycle", &id.to_le_bytes()], &hive_vault::ID)
    }

    fn cycle(&self, id: u64) -> Cycle {
        let a = self.svm.get_account(&self.cycle_pda(id)).unwrap();
        Cycle::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    fn token_amount(&self, address: &Pubkey) -> u64 {
        spl_token::state::Account::unpack(&self.svm.get_account(address).unwrap().data).unwrap().amount
    }

    fn supply(&self, mint: &Pubkey) -> u64 {
        spl_token::state::Mint::unpack(&self.svm.get_account(mint).unwrap().data).unwrap().supply
    }

    fn commit(&mut self, signer: &Keypair, targets: &[Pubkey]) -> std::result::Result<(), String> {
        let id = self.config_account().cycle_count;
        let a = acc::CommitTargets { keeper: signer.pubkey(), config: self.config, vault: self.vault, vault_hive: self.vault_hive, cycle: self.cycle_pda(id), system_program: system_program::ID };
        let curves = targets.iter().map(|m| AccountMeta::new_readonly(pda(&[b"bonding-curve", m.as_ref()], &PUMP), false)).collect();
        self.send(signer, a.to_account_metas(None), ix::CommitTargets { snapshot_hash: [7; 32], targets: targets.to_vec() }.data(), curves)
    }

    fn config_account(&self) -> hive_vault::Config {
        let a = self.svm.get_account(&self.config).unwrap();
        hive_vault::Config::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    fn pump_data(disc: [u8; 8], mode: u8, out: u64, input: u64) -> Vec<u8> {
        let mut d = disc.to_vec();
        d.push(mode);
        d.extend_from_slice(&out.to_le_bytes());
        d.extend_from_slice(&input.to_le_bytes());
        d
    }

    /// buy_hive with SOL through the Pump stand-in: spends `sol_in`, receives `hive_out`.
    fn buy_hive(&mut self, id: u64, leg: u8, max_sol: u64, sol_in: u64, hive_out: u64, disc: [u8; 8], trade: Pubkey) -> std::result::Result<(), String> {
        let a = acc::BuyHive { keeper: self.keeper.pubkey(), config: self.config, cycle: self.cycle_pda(id), vault: self.vault, vault_hive: self.vault_hive, vault_wsol: None, trade_program: trade };
        let fwd = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.pool, false),
            AccountMeta::new(self.hive, false),
            AccountMeta::new(self.vault_hive, false),
            AccountMeta::new_readonly(self.mint_auth, false),
            AccountMeta::new_readonly(spl_token::ID, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ];
        let keeper = self.keeper.insecure_clone();
        self.send(&keeper, a.to_account_metas(None), ix::BuyHive { leg, max_sol, min_hive_out: hive_out, data: Self::pump_data(disc, 0, hive_out, sol_in) }.data(), fwd)
    }

    /// buy_target paying with the vault's $HIVE: spends `hive_in`, receives `out` of `child`.
    fn buy_target(&mut self, id: u64, index: u8, child: Pubkey, max_hive: u64, hive_in: u64, out: u64) -> std::result::Result<(), String> {
        let vault_child = get_associated_token_address(&self.vault, &child);
        let a = acc::BuyTarget { keeper: self.keeper.pubkey(), config: self.config, cycle: self.cycle_pda(id), vault: self.vault, vault_hive: self.vault_hive, vault_child, trade_program: PUMP };
        let fwd = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.vault_hive, false),
            AccountMeta::new(self.pool_hive, false),
            AccountMeta::new(child, false),
            AccountMeta::new(vault_child, false),
            AccountMeta::new_readonly(self.mint_auth, false),
            AccountMeta::new_readonly(spl_token::ID, false),
        ];
        let keeper = self.keeper.insecure_clone();
        self.send(&keeper, a.to_account_metas(None), ix::BuyTarget { index, max_hive_in: max_hive, max_sol: 0, min_out: out, data: Self::pump_data(PUMP_BUY, 1, out, hive_in) }.data(), fwd)
    }

    fn burn_hive(&mut self, id: u64) -> std::result::Result<(), String> {
        let a = acc::BurnHive { config: self.config, cycle: self.cycle_pda(id), vault: self.vault, hive_mint: self.hive, vault_hive: self.vault_hive, token_program: spl_token::ID };
        let k = self.guardian.insecure_clone(); // permissionless: anyone may burn
        self.send(&k, a.to_account_metas(None), ix::BurnHive {}.data(), vec![])
    }

    fn burn_target(&mut self, id: u64, index: u8, child: Pubkey) -> std::result::Result<(), String> {
        let a = acc::BurnTarget { config: self.config, cycle: self.cycle_pda(id), vault: self.vault, child_mint: child, vault_child: get_associated_token_address(&self.vault, &child), token_program: spl_token::ID };
        let k = self.guardian.insecure_clone();
        self.send(&k, a.to_account_metas(None), ix::BurnTarget { index }.data(), vec![])
    }

    fn finalize(&mut self, id: u64) -> std::result::Result<(), String> {
        let a = acc::Finalize { config: self.config, cycle: self.cycle_pda(id) };
        let k = self.guardian.insecure_clone();
        self.send(&k, a.to_account_metas(None), ix::FinalizeCycle {}.data(), vec![])
    }
}

fn code(e: HiveError) -> String {
    format!("Custom({})", 6000 + e as u32)
}

fn expect_err(r: std::result::Result<(), String>, e: HiveError) {
    let msg = r.expect_err("expected the transaction to fail");
    assert!(msg.contains(&code(e)), "expected {} but got: {}", code(e), msg.lines().next().unwrap_or(""));
}

#[test]
fn full_cycle_buys_burns_and_closes() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let k = env.keeper.insecure_clone();
    env.commit(&k, &kids[..2]).unwrap();

    let cy = env.cycle(0);
    let rent0 = env.svm.minimum_balance_for_rent_exemption(0);
    assert_eq!(cy.budget, 4 * SOL - rent0);
    // 50% to $HIVE; the other 50% in three equal slots; the unused third slot stays in the vault.
    let slot = (cy.budget - cy.budget / 2) / 3;
    assert_eq!(cy.slot_sol_budget, slot);
    assert_eq!(cy.target_count, 2);

    let vault_before = env.svm.get_balance(&env.vault).unwrap();
    env.buy_hive(0, MAIN_LEG, cy.main_sol_budget, cy.main_sol_budget, 5_000_000, PUMP_BUY, PUMP).unwrap();
    env.buy_hive(0, 0, slot, slot, 1_000_000, PUMP_BUY, PUMP).unwrap();
    env.buy_hive(0, 1, slot, slot, 1_200_000, PUMP_BUY, PUMP).unwrap();
    assert_eq!(vault_before - env.svm.get_balance(&env.vault).unwrap(), cy.main_sol_budget + 2 * slot);
    assert_eq!(env.token_amount(&env.vault_hive), 7_200_000);

    env.buy_target(0, 0, kids[0], 1_000_000, 1_000_000, 42_000).unwrap();
    env.buy_target(0, 1, kids[1], 1_200_000, 1_200_000, 99_000).unwrap();
    assert_eq!(env.token_amount(&get_associated_token_address(&env.vault, &kids[0])), 42_000);

    // Cannot close while anything bought is unburned.
    expect_err(env.finalize(0), HiveError::UnburnedTokens);

    env.burn_hive(0).unwrap();
    env.burn_target(0, 0, kids[0]).unwrap();
    env.burn_target(0, 1, kids[1]).unwrap();
    assert_eq!(env.supply(&env.hive), 2_200_000, "only the $HIVE paid to the pool should remain");
    assert_eq!(env.supply(&kids[0]), 0);
    assert_eq!(env.supply(&kids[1]), 0);

    env.finalize(0).unwrap();
    let cy = env.cycle(0);
    assert!(cy.finalized);
    assert_eq!(cy.hive_burned, 5_000_000);
    assert_eq!(cy.child_burned[..2], [42_000, 99_000]);
    assert!(!env.config_account().open_cycle);

    // Next cycle has to wait for the minimum interval.
    env.svm.airdrop(&env.vault, SOL).unwrap();
    expect_err(env.commit(&k, &kids[..1]), HiveError::TooSoon);
    env.warp(61);
    env.commit(&k, &kids[..1]).unwrap();
    assert_eq!(env.cycle(1).id, 1);
}

#[test]
fn spending_more_than_allowed_reverts() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let k = env.keeper.insecure_clone();
    env.commit(&k, &kids[..1]).unwrap();
    let main = env.cycle(0).main_sol_budget;
    let before = env.svm.get_balance(&env.vault).unwrap();
    // Asking for more than the cycle's budget is refused up front.
    expect_err(env.buy_hive(0, MAIN_LEG, main + 1, main, 1, PUMP_BUY, PUMP), HiveError::OverBudget);
    // A trade program that takes more than max_sol is caught after the call and the whole trade reverts.
    expect_err(env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 5, 1, PUMP_BUY, PUMP), HiveError::OverBudget);
    assert_eq!(env.svm.get_balance(&env.vault).unwrap(), before);
}

#[test]
fn vault_sol_only_goes_to_allowed_buys() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let k = env.keeper.insecure_clone();
    env.commit(&k, &kids[..1]).unwrap();
    // Any program other than Pump / PumpSwap (here: the System program, which could transfer SOL out).
    expect_err(env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 1, PUMP_BUY, system_program::ID), HiveError::BadTradeProgram);
    // Pump, but an instruction that is not on the allowed buy list.
    expect_err(env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 1, [9; 8], PUMP), HiveError::BadTradeInstruction);
    // Nothing received: slippage guard.
    expect_err(env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 0, PUMP_BUY, PUMP), HiveError::Slippage);
}

#[test]
fn only_hive_paired_committed_targets_can_be_bought() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let k = env.keeper.insecure_clone();

    // A coin quoted in something other than $HIVE.
    let foreign = Pubkey::new_unique();
    put_mint(&mut env.svm, foreign, env.mint_auth);
    put_curve(&mut env.svm, foreign, Pubkey::new_unique(), 1);
    expect_err(env.commit(&k, &[foreign]), HiveError::NotHivePaired);
    // Depth 2 (a coin paired to a coin paired to $HIVE) is out.
    let deep = Pubkey::new_unique();
    put_mint(&mut env.svm, deep, env.mint_auth);
    put_curve(&mut env.svm, deep, env.hive, 2);
    expect_err(env.commit(&k, &[deep]), HiveError::NotHivePaired);
    // $HIVE itself and duplicates are refused.
    let hive = env.hive;
    expect_err(env.commit(&k, &[hive]), HiveError::InvalidTarget);
    let kids = env.children.clone();
    expect_err(env.commit(&k, &[kids[0], kids[0]]), HiveError::InvalidTarget);
    // Only the keeper can open a cycle.
    let admin = env.admin.insecure_clone();
    expect_err(env.commit(&admin, &kids[..1]), HiveError::Unauthorized);

    env.commit(&k, &kids[..1]).unwrap();
    let slot = env.cycle(0).slot_sol_budget;
    env.buy_hive(0, 0, slot, slot, 1_000, PUMP_BUY, PUMP).unwrap();
    // A coin that was not committed cannot be bought, even with valid accounts.
    expect_err(env.buy_target(0, 0, kids[2], 1_000, 1_000, 5), HiveError::InvalidTarget);
}

#[test]
fn pause_and_timelock() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let (k, g, a) = (env.keeper.insecure_clone(), env.guardian.insecure_clone(), env.admin.insecure_clone());

    let pause = |env: &mut Env, who: &Keypair, paused: bool| {
        let accs = acc::SetPaused { authority: who.pubkey(), config: env.config };
        env.send(who, accs.to_account_metas(None), ix::SetPaused { paused }.data(), vec![])
    };
    pause(&mut env, &g, true).unwrap();
    expect_err(env.commit(&k, &kids[..1]), HiveError::Paused);
    expect_err(pause(&mut env, &g, false), HiveError::Unauthorized); // guardian can stop, not restart
    expect_err(pause(&mut env, &k, true), HiveError::Unauthorized);
    pause(&mut env, &a, false).unwrap();
    env.commit(&k, &kids[..1]).unwrap();

    // Config changes wait out the 24h timelock and cannot land mid-cycle.
    let pending = pda(&[b"pending_config"], &hive_vault::ID);
    let mut p = params(env.keeper.pubkey(), env.guardian.pubkey());
    p.hive_bps = 6_000;
    let propose = acc::ProposeConfig { admin: a.pubkey(), config: env.config, pending, system_program: system_program::ID };
    env.send(&a, propose.to_account_metas(None), ix::ProposeConfig { params: p.clone() }.data(), vec![]).unwrap();
    let apply = acc::ApplyConfig { admin: a.pubkey(), config: env.config, pending };
    expect_err(env.send(&a, apply.to_account_metas(None), ix::ApplyConfig {}.data(), vec![]), HiveError::TimelockActive);
    // Before the cycle timeout only the keeper may move a target's earmark to the burn.
    let r = acc::Reassign { caller: g.pubkey(), config: env.config, cycle: env.cycle_pda(0) };
    expect_err(env.send(&g, r.to_account_metas(None), ix::ReassignToBurn { index: 0 }.data(), vec![]), HiveError::Unauthorized);

    env.warp(DAY);
    // After the timeout anyone may, so a stalled keeper cannot leave $HIVE stuck unburned.
    env.send(&g, r.to_account_metas(None), ix::ReassignToBurn { index: 0 }.data(), vec![]).unwrap();
    expect_err(env.send(&a, apply.to_account_metas(None), ix::ApplyConfig {}.data(), vec![]), HiveError::CycleOpen);

    // Nothing was bought, so the cycle can close; then the change applies.
    env.finalize(0).unwrap();
    env.send(&a, apply.to_account_metas(None), ix::ApplyConfig {}.data(), vec![]).unwrap();
    let c = env.config_account();
    assert_eq!(c.params.hive_bps, 6_000);
    assert_eq!(c.version, 2);
}

#[test]
fn bad_params_are_rejected() {
    let mut env = Env::new();
    let a = env.admin.insecure_clone();
    let pending = pda(&[b"pending_config"], &hive_vault::ID);
    let mut p = params(env.keeper.pubkey(), env.guardian.pubkey());
    p.timelock_seconds = 60;
    let propose = acc::ProposeConfig { admin: a.pubkey(), config: env.config, pending, system_program: system_program::ID };
    expect_err(env.send(&a, propose.to_account_metas(None), ix::ProposeConfig { params: p }.data(), vec![]), HiveError::InvalidParams);
    let mut p = params(env.keeper.pubkey(), env.guardian.pubkey());
    p.hive_bps = 10_001;
    expect_err(env.send(&a, propose.to_account_metas(None), ix::ProposeConfig { params: p }.data(), vec![]), HiveError::InvalidParams);
    // Only the admin can propose.
    let g = env.guardian.insecure_clone();
    let propose_g = acc::ProposeConfig { admin: g.pubkey(), config: env.config, pending, system_program: system_program::ID };
    expect_err(env.send(&g, propose_g.to_account_metas(None), ix::ProposeConfig { params: params(env.keeper.pubkey(), g.pubkey()) }.data(), vec![]), HiveError::Unauthorized);
}

/// The keeper (services/keeper/src/chain.ts) reads Config and Cycle by raw byte offset.
/// This pins those offsets to the real on-chain layout.
#[test]
fn keeper_byte_offsets_match_the_account_layout() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let k = env.keeper.insecure_clone();
    env.commit(&k, &kids[..2]).unwrap();
    let slot = env.cycle(0).slot_sol_budget;
    env.buy_hive(0, 1, slot, slot / 2, 777, PUMP_BUY, PUMP).unwrap();

    let c = env.svm.get_account(&env.config).unwrap().data;
    let u64_at = |d: &[u8], o: usize| u64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    assert_eq!(c[168], 0, "paused");
    assert_eq!(u64_at(&c, 601), 1, "cycle_count");
    assert_eq!(c[609], 1, "open_cycle");
    assert_eq!(i64::from_le_bytes(c[610..618].try_into().unwrap()), 0, "last_cycle_ts");

    let cy = env.cycle(0);
    let d = env.svm.get_account(&env.cycle_pda(0)).unwrap().data;
    assert_eq!(d[144], 2, "target_count");
    assert_eq!(&d[48..80], kids[0].as_ref(), "targets[0]");
    assert_eq!(&d[80..112], kids[1].as_ref(), "targets[1]");
    assert_eq!(u64_at(&d, 153), cy.main_sol_budget);
    assert_eq!(u64_at(&d, 161), cy.slot_sol_budget);
    assert_eq!(u64_at(&d, 169), cy.sol_spent_main);
    assert_eq!(u64_at(&d, 177 + 8), slot / 2, "sol_spent_target[1]");
    assert_eq!(u64_at(&d, 201), cy.hive_to_burn);
    assert_eq!(u64_at(&d, 209 + 8), 777, "hive_for_target[1]");
    assert_eq!(u64_at(&d, 241), cy.child_bought[0]);
    assert_eq!(u64_at(&d, 265), cy.child_burned[0]);
    assert_eq!(d[297], 0, "finalized");
}
