//! Offline end-to-end tests of the compiled vault and both venue fixtures.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    bpf_loader_upgradeable::{self, UpgradeableLoaderState},
    instruction::Instruction,
    program_option::COption,
    program_pack::Pack,
    system_program,
};
use anchor_lang::{InstructionData, ToAccountMetas};
use anchor_spl::associated_token::{
    get_associated_token_address, get_associated_token_address_with_program_id,
};
use anchor_spl::token_2022::spl_token_2022;
use anchor_spl::token::spl_token;
use hive_vault::{accounts as acc, instruction as ix, Cycle, HiveError, Params, MAIN_LEG};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

use hive_vault::{
    CURVE_BUY as PUMP_BUY, PUMP_AMM_PROGRAM_ID as PUMP_AMM, PUMP_PROGRAM_ID as PUMP, SWAP_BUY,
};
const NATIVE: Pubkey = spl_token::native_mint::ID;
const BASE_RESERVE: u64 = 100_000_000;
const SOL_RESERVE: u64 = 100_000 * SOL;
const HIVE_RESERVE: u64 = 10 * SOL;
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
    vault_wsol: Pubkey,
    program_data: Pubkey,
    mint_auth: Pubkey,
    children: Vec<Pubkey>,
}

fn put_mint(svm: &mut LiteSVM, mint: Pubkey, authority: Pubkey) {
    let mut data = vec![0u8; spl_token::state::Mint::LEN];
    spl_token::state::Mint {
        mint_authority: COption::Some(authority),
        supply: 0,
        decimals: 6,
        is_initialized: true,
        freeze_authority: COption::None,
    }
    .pack_into_slice(&mut data);
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        mint,
        Account {
            lamports,
            data,
            owner: spl_token::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn put_token_account(svm: &mut LiteSVM, address: Pubkey, mint: Pubkey, owner: Pubkey) {
    let mut data = vec![0u8; spl_token::state::Account::LEN];
    let rent = svm.minimum_balance_for_rent_exemption(data.len());
    spl_token::state::Account {
        mint,
        owner,
        amount: 0,
        delegate: COption::None,
        state: spl_token::state::AccountState::Initialized,
        is_native: if mint == NATIVE {
            COption::Some(rent)
        } else {
            COption::None
        },
        delegated_amount: 0,
        close_authority: COption::None,
    }
    .pack_into_slice(&mut data);
    put_account(svm, address, spl_token::ID, data, false);
}

/// A Pump bonding curve as the vault reads it: quote mint at 83, mayhem flag at 81, depth at 141.
fn put_curve(svm: &mut LiteSVM, mint: Pubkey, quote: Pubkey, depth: u8) -> Pubkey {
    let address = pda(&[b"bonding-curve", mint.as_ref()], &PUMP);
    let mut data = vec![0u8; 150];
    data[..8].copy_from_slice(&[23, 183, 248, 55, 96, 216, 172, 96]);
    data[8..16].copy_from_slice(&BASE_RESERVE.to_le_bytes());
    data[16..24].copy_from_slice(
        &(if quote == Pubkey::default() {
            SOL_RESERVE
        } else {
            HIVE_RESERVE
        })
        .to_le_bytes(),
    );
    data[83..115].copy_from_slice(quote.as_ref());
    data[141] = depth;
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        address,
        Account {
            lamports,
            data,
            owner: PUMP,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
    address
}

fn params(keeper: Pubkey, guardian: Pubkey) -> Params {
    Params {
        keeper,
        guardian,
        hive_bps: 5_000,
        max_targets: 3,
        reserved: 0,
        max_spend_per_cycle: 10 * SOL,
        min_vault_lamports: SOL / 10,
        min_cycle_interval: 60,
        timelock_seconds: DAY,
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

impl Env {
    fn new() -> Self {
        let mut env = Self::uninitialized();
        let admin = env.admin.insecure_clone();
        env.initialize(&admin, true).unwrap();
        env
    }

    fn uninitialized() -> Self {
        let mut svm = LiteSVM::new();
        let mut clock: Clock = svm.get_sysvar();
        clock.unix_timestamp = 1_765_000_000;
        clock.slot = 2;
        svm.set_sysvar(&clock);
        svm.add_program_from_file(
            PUMP,
            root().join("tests/programs/mock-pump/target/deploy/mock_pump.so"),
        )
        .expect("build mock-pump first");
        svm.add_program_from_file(
            PUMP_AMM,
            root().join("tests/programs/mock-pump-amm/target/deploy/mock_pump_amm.so"),
        )
        .expect("build mock-pump-amm first");
        let (admin, keeper, guardian) = (Keypair::new(), Keypair::new(), Keypair::new());
        for k in [&admin, &keeper, &guardian] {
            svm.airdrop(&k.pubkey(), 10 * SOL).unwrap();
        }
        let loader = bpf_loader_upgradeable::ID;
        let program_data = pda(&[hive_vault::ID.as_ref()], &loader);
        let mut bytes = bincode::serialize(&UpgradeableLoaderState::ProgramData {
            slot: 0,
            upgrade_authority_address: Some(admin.pubkey()),
        })
        .unwrap();
        bytes.resize(UpgradeableLoaderState::size_of_programdata_metadata(), 0);
        bytes.extend(
            std::fs::read(root().join("target/deploy/hive_vault.so"))
                .expect("build hive-vault first"),
        );
        put_account(&mut svm, program_data, loader, bytes, false);
        let program = bincode::serialize(&UpgradeableLoaderState::Program {
            programdata_address: program_data,
        })
        .unwrap();
        put_account(&mut svm, hive_vault::ID, loader, program, true);
        let mint_auth = pda(&[b"mint-auth"], &PUMP);
        let hive = Pubkey::new_unique();
        put_mint(&mut svm, hive, mint_auth);
        put_curve(&mut svm, hive, Pubkey::default(), 0);
        put_mint(&mut svm, NATIVE, Pubkey::default());
        let config = pda(&[b"config"], &hive_vault::ID);
        let vault = pda(&[b"sol_vault"], &hive_vault::ID);
        let vault_hive = get_associated_token_address(&vault, &hive);
        let vault_wsol = get_associated_token_address(&vault, &NATIVE);
        put_token_account(&mut svm, vault_hive, hive, vault);
        put_token_account(&mut svm, vault_wsol, NATIVE, vault);
        let mut children = vec![];
        for _ in 0..3 {
            let m = Pubkey::new_unique();
            put_mint(&mut svm, m, mint_auth);
            put_curve(&mut svm, m, hive, 1);
            put_token_account(&mut svm, get_associated_token_address(&vault, &m), m, vault);
            children.push(m);
        }
        Env {
            svm,
            admin,
            keeper,
            guardian,
            hive,
            config,
            vault,
            vault_hive,
            vault_wsol,
            program_data,
            mint_auth,
            children,
        }
    }

    fn initialize(&mut self, signer: &Keypair, pumpswap: bool) -> std::result::Result<(), String> {
        let mut p = params(self.keeper.pubkey(), self.guardian.pubkey());
        p.pumpswap_enabled = pumpswap;
        self.initialize_with(signer, p)
    }

    fn initialize_with(&mut self, signer: &Keypair, p: Params) -> std::result::Result<(), String> {
        let a = acc::Initialize {
            admin: signer.pubkey(),
            config: self.config,
            vault: self.vault,
            hive_mint: self.hive,
            program: hive_vault::ID,
            program_data: self.program_data,
            system_program: system_program::ID,
        };
        self.send(
            signer,
            a.to_account_metas(None),
            ix::Initialize { params: p }.data(),
            vec![],
        )
    }

    fn send(
        &mut self,
        signer: &Keypair,
        mut metas: Vec<AccountMeta>,
        data: Vec<u8>,
        extra: Vec<AccountMeta>,
    ) -> std::result::Result<(), String> {
        metas.extend(extra);
        let i = Instruction {
            program_id: hive_vault::ID,
            accounts: metas,
            data,
        };
        self.svm.expire_blockhash();
        let tx = Transaction::new_signed_with_payer(
            &[i],
            Some(&signer.pubkey()),
            &[signer],
            self.svm.latest_blockhash(),
        );
        self.svm
            .send_transaction(tx)
            .map(|_| ())
            .map_err(|e| format!("{:?} | {}", e.err, e.meta.logs.join("\n")))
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
        spl_token::state::Account::unpack(&self.svm.get_account(address).unwrap().data)
            .unwrap()
            .amount
    }

    fn supply(&self, mint: &Pubkey) -> u64 {
        spl_token::state::Mint::unpack(&self.svm.get_account(mint).unwrap().data)
            .unwrap()
            .supply
    }

    fn commit(&mut self, signer: &Keypair, targets: &[Pubkey]) -> std::result::Result<(), String> {
        let id = self.config_account().cycle_count;
        let a = acc::CommitTargets {
            keeper: signer.pubkey(),
            config: self.config,
            vault: self.vault,
            vault_hive: self.vault_hive,
            cycle: self.cycle_pda(id),
            system_program: system_program::ID,
        };
        let markets = std::iter::once(self.hive)
            .chain(targets.iter().copied())
            .flat_map(|mint| {
                let mut accounts = self.market_accounts(mint);
                accounts.push(ro(price_log_address(mint)));
                accounts
            })
            .collect();
        self.send(
            signer,
            a.to_account_metas(None),
            ix::CommitTargets {
                snapshot_hash: [7; 32],
                targets: targets.to_vec(),
            }
            .data(),
            markets,
        )
    }

    fn market_accounts(&self, mint: Pubkey) -> Vec<AccountMeta> {
        let curve = curve_address(mint);
        let mut accounts = vec![ro(mint), ro(curve)];
        if self.svm.get_account(&curve).unwrap().data[48] == 1 {
            let quote = if mint == self.hive { NATIVE } else { self.hive };
            let pool = pool_address(mint, quote).0;
            accounts.extend([
                ro(pool),
                ro(get_associated_token_address(&pool, &mint)),
                ro(get_associated_token_address(&pool, &quote)),
            ]);
        }
        accounts
    }

    fn record_price(&mut self, signer: &Keypair, mint: Pubkey) -> std::result::Result<(), String> {
        let a = acc::RecordPrice {
            keeper: signer.pubkey(),
            config: self.config,
            hive_mint: self.hive,
            price_log: price_log_address(mint),
            system_program: system_program::ID,
        };
        self.send(
            signer,
            a.to_account_metas(None),
            ix::RecordPrice { mint }.data(),
            self.market_accounts(mint),
        )
    }

    fn price_log(&self, mint: Pubkey) -> hive_vault::PriceLog {
        let account = self.svm.get_account(&price_log_address(mint)).unwrap();
        hive_vault::PriceLog::try_deserialize(&mut account.data.as_slice()).unwrap()
    }

    fn config_account(&self) -> hive_vault::Config {
        let a = self.svm.get_account(&self.config).unwrap();
        hive_vault::Config::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    fn complete(&mut self, base: Pubkey, quote: Pubkey) {
        let curve = curve_address(base);
        let mut account = self.svm.get_account(&curve).unwrap();
        account.data[48] = 1;
        self.svm.set_account(curve, account).unwrap();
        let (pool, bump) = pool_address(base, quote);
        let base_ta = get_associated_token_address(&pool, &base);
        let quote_ta = get_associated_token_address(&pool, &quote);
        let mut data = vec![0; 261];
        data[..8].copy_from_slice(&[241, 154, 109, 4, 17, 177, 109, 188]);
        data[8] = bump;
        data[11..43].copy_from_slice(pool_authority(base).as_ref());
        data[43..75].copy_from_slice(base.as_ref());
        data[75..107].copy_from_slice(quote.as_ref());
        data[139..171].copy_from_slice(base_ta.as_ref());
        data[171..203].copy_from_slice(quote_ta.as_ref());
        put_account(&mut self.svm, pool, PUMP_AMM, data, false);
        put_token_account(&mut self.svm, base_ta, base, pool);
        put_token_account(&mut self.svm, quote_ta, quote, pool);
        set_token_amount(&mut self.svm, base_ta, BASE_RESERVE);
        set_token_amount(
            &mut self.svm,
            quote_ta,
            if quote == NATIVE {
                SOL_RESERVE
            } else {
                HIVE_RESERVE
            },
        );
        add_mint_supply(&mut self.svm, base, BASE_RESERVE);
        if quote != NATIVE {
            add_mint_supply(&mut self.svm, quote, HIVE_RESERVE);
        }
    }

    fn forwarded(
        &mut self,
        base: Pubkey,
        quote: Pubkey,
        trade: Pubkey,
        behavior: [u64; 4],
    ) -> Vec<AccountMeta> {
        let global = Pubkey::new_unique();
        put_account(
            &mut self.svm,
            global,
            trade,
            behavior.into_iter().flat_map(u64::to_le_bytes).collect(),
            false,
        );
        let base_program = self.svm.get_account(&base).unwrap().owner;
        let quote_program = self.svm.get_account(&quote).unwrap().owner;
        let base_ata = get_associated_token_address_with_program_id(&self.vault, &base, &base_program);
        let quote_ata =
            get_associated_token_address_with_program_id(&self.vault, &quote, &quote_program);
        if trade == PUMP_AMM {
            let pool = pool_address(base, quote).0;
            vec![
                rw(pool),
                rw(self.vault),
                ro(global),
                ro(base),
                ro(quote),
                rw(base_ata),
                rw(quote_ata),
                rw(get_associated_token_address(&pool, &base)),
                rw(get_associated_token_address(&pool, &quote)),
                ro(base_program),
                ro(quote_program),
                ro(system_program::ID),
                ro(global),
                ro(global),
                ro(global),
                ro(global),
                ro(PUMP_AMM),
            ]
        } else {
            let curve = curve_address(base);
            let curve_quote = get_associated_token_address_with_program_id(&curve, &quote, &quote_program);
            let curve_wsol = get_associated_token_address(&curve, &NATIVE);
            for (address, mint) in [(curve_quote, quote), (curve_wsol, NATIVE)] {
                if self.svm.get_account(&address).is_none() {
                    put_token_account(&mut self.svm, address, mint, curve);
                    if mint != NATIVE && quote_program != spl_token::ID {
                        let mut account = self.svm.get_account(&address).unwrap();
                        account.owner = quote_program;
                        self.svm.set_account(address, account).unwrap();
                    }
                }
            }
            vec![
                ro(global),
                rw(base),
                ro(quote),
                ro(base_program),
                ro(quote_program),
                ro(anchor_spl::associated_token::ID),
                ro(global),
                ro(global),
                ro(global),
                ro(global),
                rw(curve),
                ro(global),
                rw(curve_quote),
                rw(self.vault),
                rw(base_ata),
                rw(quote_ata),
                ro(global),
                rw(self.vault_wsol),
                ro(global),
                ro(global),
                ro(global),
                rw(curve_wsol),
                ro(global),
                ro(global),
                ro(system_program::ID),
                ro(self.mint_auth),
                ro(PUMP),
            ]
        }
    }

    fn send_buy_hive(
        &mut self,
        id: u64,
        leg: u8,
        max_sol: u64,
        minimum: u64,
        trade: Pubkey,
        data: Vec<u8>,
        fwd: Vec<AccountMeta>,
    ) -> std::result::Result<(), String> {
        let a = acc::BuyHive {
            keeper: self.keeper.pubkey(),
            config: self.config,
            cycle: self.cycle_pda(id),
            vault: self.vault,
            vault_hive: self.vault_hive,
            vault_wsol: self.vault_wsol,
            curve: curve_address(self.hive),
            trade_program: trade,
            system_program: system_program::ID,
            token_program: spl_token::ID,
        };
        let keeper = self.keeper.insecure_clone();
        self.send(
            &keeper,
            a.to_account_metas(None),
            ix::BuyHive {
                leg,
                max_sol,
                min_hive_out: minimum,
                data,
            }
            .data(),
            fwd,
        )
    }

    fn buy_hive(
        &mut self,
        id: u64,
        leg: u8,
        max_sol: u64,
        sol_in: u64,
        hive_out: u64,
        disc: [u8; 8],
        trade: Pubkey,
    ) -> std::result::Result<(), String> {
        let fwd = self.forwarded(self.hive, NATIVE, trade, [sol_in, hive_out, 0, 0]);
        let mut data = buy_data(disc);
        if disc == SWAP_BUY {
            // buy_exact_quote_in_v2 arg 0: the exact quote the vault wraps and spends.
            data[8..16].copy_from_slice(&sol_in.to_le_bytes());
        }
        self.send_buy_hive(id, leg, max_sol, hive_out, trade, data, fwd)
    }

    fn buy_target(
        &mut self,
        id: u64,
        index: u8,
        child: Pubkey,
        max_hive: u64,
        hive_in: u64,
        out: u64,
    ) -> std::result::Result<(), String> {
        self.buy_target_with(
            id,
            index,
            child,
            max_hive,
            0,
            out,
            PUMP,
            [hive_in, out, 0, 0],
        )
    }

    fn buy_target_with(
        &mut self,
        id: u64,
        index: u8,
        child: Pubkey,
        max_hive_in: u64,
        max_sol: u64,
        min_out: u64,
        trade: Pubkey,
        behavior: [u64; 4],
    ) -> std::result::Result<(), String> {
        let vault_child = get_associated_token_address(&self.vault, &child);
        let a = acc::BuyTarget {
            keeper: self.keeper.pubkey(),
            config: self.config,
            cycle: self.cycle_pda(id),
            vault: self.vault,
            vault_hive: self.vault_hive,
            vault_child,
            vault_wsol: self.vault_wsol,
            curve: curve_address(child),
            trade_program: trade,
            token_program: spl_token::ID,
        };
        let fwd = self.forwarded(child, self.hive, trade, behavior);
        let keeper = self.keeper.insecure_clone();
        let data = buy_data(if trade == PUMP { PUMP_BUY } else { SWAP_BUY });
        self.send(
            &keeper,
            a.to_account_metas(None),
            ix::BuyTarget {
                index,
                max_hive_in,
                max_sol,
                min_out,
                data,
            }
            .data(),
            fwd,
        )
    }

    fn burn_hive(&mut self, id: u64) -> std::result::Result<(), String> {
        let a = acc::BurnHive {
            config: self.config,
            cycle: self.cycle_pda(id),
            vault: self.vault,
            hive_mint: self.hive,
            vault_hive: self.vault_hive,
            token_program: spl_token::ID,
        };
        let k = self.guardian.insecure_clone(); // permissionless: anyone may burn
        self.send(&k, a.to_account_metas(None), ix::BurnHive {}.data(), vec![])
    }

    fn burn_target(
        &mut self,
        id: u64,
        index: u8,
        child: Pubkey,
    ) -> std::result::Result<(), String> {
        let a = acc::BurnTarget {
            config: self.config,
            cycle: self.cycle_pda(id),
            vault: self.vault,
            child_mint: child,
            vault_child: get_associated_token_address(&self.vault, &child),
            token_program: spl_token::ID,
        };
        let k = self.guardian.insecure_clone();
        self.send(
            &k,
            a.to_account_metas(None),
            ix::BurnTarget { index }.data(),
            vec![],
        )
    }

    fn finalize(&mut self, id: u64) -> std::result::Result<(), String> {
        self.finish(id, &self.keeper.insecure_clone(), false)
    }

    fn finish(
        &mut self,
        id: u64,
        signer: &Keypair,
        abandon: bool,
    ) -> std::result::Result<(), String> {
        let a = acc::Finalize {
            config: self.config,
            cycle: self.cycle_pda(id),
            caller: signer.pubkey(),
        };
        let data = if abandon {
            ix::AbandonCycle {}.data()
        } else {
            ix::FinalizeCycle {}.data()
        };
        self.send(signer, a.to_account_metas(None), data, vec![])
    }
}

fn code(e: HiveError) -> String {
    format!("Custom({})", 6000 + e as u32)
}

/// The venue tried to take more wSOL than the vault wrapped: either the token program refuses
/// (InsufficientFunds, Custom(1) at the top level) or the vault's cap check does. Both roll back.
fn expect_overspend_rejected(r: std::result::Result<(), String>) {
    let msg = r.expect_err("expected the overspend to fail");
    assert!(
        msg.contains(&code(HiveError::OverBudget)) || msg.contains("Custom(1)"),
        "expected OverBudget or token InsufficientFunds, got: {msg}"
    );
}

fn expect_err(r: std::result::Result<(), String>, e: HiveError) {
    let msg = r.expect_err("expected the transaction to fail");
    assert!(
        msg.contains(&code(e)),
        "expected {} but got: {}",
        code(e),
        msg.lines().next().unwrap_or("")
    );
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
    // 50% to $HIVE; the other 50% split evenly between the two committed coins (25% each).
    let slot = (cy.budget - cy.budget / 2) / 2;
    assert_eq!(cy.slot_sol_budget, slot);
    assert_eq!(cy.target_count, 2);

    let vault_before = env.svm.get_balance(&env.vault).unwrap();
    env.buy_hive(
        0,
        MAIN_LEG,
        cy.main_sol_budget,
        cy.main_sol_budget,
        5_000_000,
        PUMP_BUY,
        PUMP,
    )
    .unwrap();
    env.buy_hive(0, 0, slot, slot, 1_000_000, PUMP_BUY, PUMP)
        .unwrap();
    env.buy_hive(0, 1, slot, slot, 1_200_000, PUMP_BUY, PUMP)
        .unwrap();
    assert_eq!(
        vault_before - env.svm.get_balance(&env.vault).unwrap(),
        cy.main_sol_budget + 2 * slot
    );
    assert_eq!(env.token_amount(&env.vault_hive), 7_200_000);

    env.buy_target(0, 0, kids[0], 1_000_000, 1_000_000, 42_000)
        .unwrap();
    env.buy_target(0, 1, kids[1], 1_200_000, 1_200_000, 99_000)
        .unwrap();
    assert_eq!(
        env.token_amount(&get_associated_token_address(&env.vault, &kids[0])),
        42_000
    );

    // Cannot close while anything bought is unburned.
    expect_err(env.finalize(0), HiveError::UnburnedTokens);

    env.burn_hive(0).unwrap();
    env.burn_target(0, 0, kids[0]).unwrap();
    env.burn_target(0, 1, kids[1]).unwrap();
    assert_eq!(
        env.supply(&env.hive),
        2_200_000,
        "only the $HIVE paid to the pool should remain"
    );
    assert_eq!(env.supply(&kids[0]), 0);
    assert_eq!(env.supply(&kids[1]), 0);

    env.finalize(0).unwrap();
    let cy = env.cycle(0);
    assert!(cy.finalized);
    assert_eq!(cy.outcome, 1);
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
    expect_err(
        env.buy_hive(0, MAIN_LEG, main + 1, main, 1, PUMP_BUY, PUMP),
        HiveError::OverBudget,
    );
    // A trade program that takes more than max_sol is caught after the call and the whole trade reverts.
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 5, 1, PUMP_BUY, PUMP),
        HiveError::OverBudget,
    );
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
    expect_err(
        env.buy_hive(
            0,
            MAIN_LEG,
            SOL / 10,
            SOL / 10,
            1,
            PUMP_BUY,
            system_program::ID,
        ),
        HiveError::BadTradeRoute,
    );
    // Pump, but an instruction that is not on the allowed buy list.
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 1, [9; 8], PUMP),
        HiveError::BadTradeRoute,
    );
    // Nothing received: slippage guard.
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 0, PUMP_BUY, PUMP),
        HiveError::Slippage,
    );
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
    expect_err(
        env.commit(&k, &[kids[0], kids[0]]),
        HiveError::InvalidTarget,
    );
    // Only the keeper can open a cycle.
    let admin = env.admin.insecure_clone();
    expect_err(env.commit(&admin, &kids[..1]), HiveError::Unauthorized);

    env.commit(&k, &kids[..1]).unwrap();
    // One committed coin gets the whole ecosystem half; spend a third of it (the old one-slot size) here.
    let slot = env.cycle(0).slot_sol_budget;
    assert_eq!(slot, (env.cycle(0).budget - env.cycle(0).budget / 2));
    let amount = slot / 3;
    env.buy_hive(0, 0, amount, amount, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    // A coin that was not committed cannot be bought, even with valid accounts.
    expect_err(
        env.buy_target(0, 0, kids[2], 1_000, 1_000, 5),
        HiveError::InvalidTarget,
    );
}

#[test]
fn pause_and_timelock() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let (k, g, a) = (
        env.keeper.insecure_clone(),
        env.guardian.insecure_clone(),
        env.admin.insecure_clone(),
    );

    let pause = |env: &mut Env, who: &Keypair, paused: bool| {
        let accs = acc::SetPaused {
            authority: who.pubkey(),
            config: env.config,
        };
        env.send(
            who,
            accs.to_account_metas(None),
            ix::SetPaused { paused }.data(),
            vec![],
        )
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
    let propose = acc::ProposeConfig {
        admin: a.pubkey(),
        config: env.config,
        pending,
        system_program: system_program::ID,
    };
    env.send(
        &a,
        propose.to_account_metas(None),
        ix::ProposeConfig { params: p.clone() }.data(),
        vec![],
    )
    .unwrap();
    let apply = acc::ApplyConfig {
        admin: a.pubkey(),
        config: env.config,
        pending,
    };
    expect_err(
        env.send(
            &a,
            apply.to_account_metas(None),
            ix::ApplyConfig {}.data(),
            vec![],
        ),
        HiveError::TimelockActive,
    );
    // Before the cycle timeout only the keeper may move a target's earmark to the burn.
    let r = acc::Reassign {
        caller: g.pubkey(),
        config: env.config,
        cycle: env.cycle_pda(0),
    };
    expect_err(
        env.send(
            &g,
            r.to_account_metas(None),
            ix::ReassignToBurn { index: 0 }.data(),
            vec![],
        ),
        HiveError::Unauthorized,
    );

    env.warp(DAY);
    // After the timeout anyone may, so a stalled keeper cannot leave $HIVE stuck unburned.
    env.send(
        &g,
        r.to_account_metas(None),
        ix::ReassignToBurn { index: 0 }.data(),
        vec![],
    )
    .unwrap();
    expect_err(
        env.send(
            &a,
            apply.to_account_metas(None),
            ix::ApplyConfig {}.data(),
            vec![],
        ),
        HiveError::CycleOpen,
    );

    // Nothing was bought, so the cycle can close; then the change applies.
    env.finalize(0).unwrap();
    env.send(
        &a,
        apply.to_account_metas(None),
        ix::ApplyConfig {}.data(),
        vec![],
    )
    .unwrap();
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
    let propose = acc::ProposeConfig {
        admin: a.pubkey(),
        config: env.config,
        pending,
        system_program: system_program::ID,
    };
    expect_err(
        env.send(
            &a,
            propose.to_account_metas(None),
            ix::ProposeConfig { params: p }.data(),
            vec![],
        ),
        HiveError::InvalidParams,
    );
    let mut p = params(env.keeper.pubkey(), env.guardian.pubkey());
    p.hive_bps = 10_001;
    expect_err(
        env.send(
            &a,
            propose.to_account_metas(None),
            ix::ProposeConfig { params: p }.data(),
            vec![],
        ),
        HiveError::InvalidParams,
    );
    // Only the admin can propose.
    let g = env.guardian.insecure_clone();
    let propose_g = acc::ProposeConfig {
        admin: g.pubkey(),
        config: env.config,
        pending,
        system_program: system_program::ID,
    };
    expect_err(
        env.send(
            &g,
            propose_g.to_account_metas(None),
            ix::ProposeConfig {
                params: params(env.keeper.pubkey(), g.pubkey()),
            }
            .data(),
            vec![],
        ),
        HiveError::Unauthorized,
    );
}

/// The keeper (services/keeper/src/chain.ts) reads Config and Cycle by raw byte offset.
/// This pins those offsets to the real on-chain layout.
#[test]
fn keeper_byte_offsets_match_the_account_layout() {
    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let kids = env.children.clone();
    let k = env.keeper.insecure_clone();
    env.record_price(&k, env.hive).unwrap();
    env.commit(&k, &kids[..2]).unwrap();
    let slot = env.cycle(0).slot_sol_budget;
    env.buy_hive(0, 1, slot, slot / 2, 777, PUMP_BUY, PUMP)
        .unwrap();

    let c = env.svm.get_account(&env.config).unwrap().data;
    let u64_at = |d: &[u8], o: usize| u64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    let cy = env.cycle(0);
    let d = env.svm.get_account(&env.cycle_pda(0)).unwrap().data;
    let cfg = env.config_account();
    let params = cfg.params;
    macro_rules! field {
        ($bytes:expr, $name:literal, $offset:literal, $value:expr) => {{
            let value = $value.try_to_vec().unwrap();
            assert_eq!(
                &$bytes[$offset..$offset + value.len()],
                value.as_slice(),
                $name
            );
            eprintln!("{} = {}", $name, $offset);
        }};
    }
    field!(c, "Config.paused", 168, cfg.paused);
    field!(c, "Config.cycle_count", 577, cfg.cycle_count);
    field!(c, "Config.open_cycle", 585, cfg.open_cycle);
    field!(c, "Config.last_cycle_ts", 586, cfg.last_cycle_ts);
    field!(c, "Config.params.keeper", 169, params.keeper);
    field!(c, "Config.params.guardian", 201, params.guardian);
    field!(c, "Config.params.hive_bps", 233, params.hive_bps);
    field!(c, "Config.params.max_targets", 235, params.max_targets);
    field!(
        c,
        "Config.params.reserved",
        236,
        params.reserved
    );
    field!(
        c,
        "Config.params.max_spend_per_cycle",
        237,
        params.max_spend_per_cycle
    );
    field!(
        c,
        "Config.params.min_vault_lamports",
        245,
        params.min_vault_lamports
    );
    field!(
        c,
        "Config.params.min_cycle_interval",
        253,
        params.min_cycle_interval
    );
    field!(
        c,
        "Config.params.timelock_seconds",
        261,
        params.timelock_seconds
    );
    field!(c, "Config.params.cycle_timeout", 269, params.cycle_timeout);
    field!(
        c,
        "Config.params.pumpswap_enabled",
        277,
        params.pumpswap_enabled
    );
    field!(
        c,
        "Config.params.max_slippage_bps",
        278,
        params.max_slippage_bps
    );
    field!(
        c,
        "Config.params.max_price_move_bps",
        280,
        params.max_price_move_bps
    );
    field!(c, "Config.params.blocklist", 282, params.blocklist);
    field!(c, "Config.params.sample_spacing", 538, params.sample_spacing);
    field!(c, "Config.params.min_samples", 546, params.min_samples);
    field!(c, "Config.params.sample_window", 547, params.sample_window);
    field!(c, "Config.params.min_sol_liquidity", 555, params.min_sol_liquidity);
    field!(c, "Config.params.min_hive_liquidity", 563, params.min_hive_liquidity);
    field!(c, "Config.params.max_impact_bps", 571, params.max_impact_bps);
    field!(d, "Cycle.id", 8, cy.id);
    field!(d, "Cycle.snapshot_hash", 16, cy.snapshot_hash);
    field!(d, "Cycle.targets", 48, cy.targets);
    field!(d, "Cycle.budget", 145, cy.budget);
    field!(d, "Cycle.target_count", 144, cy.target_count);
    field!(d, "Cycle.main_sol_budget", 153, cy.main_sol_budget);
    field!(d, "Cycle.slot_sol_budget", 161, cy.slot_sol_budget);
    field!(d, "Cycle.sol_spent_main", 169, cy.sol_spent_main);
    field!(d, "Cycle.sol_spent_target", 177, cy.sol_spent_target);
    field!(d, "Cycle.hive_to_burn", 201, cy.hive_to_burn);
    field!(d, "Cycle.hive_for_target", 209, cy.hive_for_target);
    field!(d, "Cycle.hive_burned", 233, cy.hive_burned);
    field!(d, "Cycle.child_bought", 241, cy.child_bought);
    field!(d, "Cycle.child_burned", 265, cy.child_burned);
    field!(d, "Cycle.started_at", 289, cy.started_at);
    field!(d, "Cycle.bump", 298, cy.bump);
    field!(d, "Cycle.finalized", 297, cy.finalized);
    field!(d, "Cycle.hive_ref", 299, cy.hive_ref);
    field!(d, "Cycle.target_refs", 315, cy.target_refs);
    field!(d, "Cycle.outcome", 363, cy.outcome);
    assert_eq!(cy.outcome, 0);
    assert_eq!(d.len(), 364);

    let log = env.price_log(env.hive);
    let price = env.svm.get_account(&price_log_address(env.hive)).unwrap().data;
    field!(price, "PriceLog.mint", 8, log.mint);
    field!(price, "PriceLog.samples", 40, log.samples);
    field!(price, "PriceLog.samples[0].ts", 40, log.samples[0].ts);
    field!(price, "PriceLog.samples[0].base", 48, log.samples[0].base);
    field!(price, "PriceLog.samples[0].quote", 56, log.samples[0].quote);
    field!(price, "PriceLog.head", 232, log.head);
    field!(price, "PriceLog.count", 233, log.count);
    field!(price, "PriceLog.bump", 234, log.bump);
    assert_eq!(price.len(), 235);

    assert_eq!(d[144], 2);
    assert_eq!(&d[48..80], kids[0].as_ref());
    assert_eq!(&d[80..112], kids[1].as_ref());
    assert_eq!(u64_at(&d, 185), slot / 2);
    assert_eq!(u64_at(&d, 217), 777);
    // References start at the committed reserves and advance only by the vault's own fills.
    assert!(cy.hive_ref[0] <= BASE_RESERVE && cy.hive_ref[1] >= SOL_RESERVE);
    for r in &cy.target_refs[..2] {
        assert!(r[0] <= BASE_RESERVE && r[1] >= HIVE_RESERVE);
    }
    assert_eq!(cy.target_refs[2], [0, 0]);
}

fn put_account(svm: &mut LiteSVM, address: Pubkey, owner: Pubkey, data: Vec<u8>, executable: bool) {
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        address,
        Account {
            lamports,
            owner,
            data,
            executable,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn set_token_amount(svm: &mut LiteSVM, address: Pubkey, amount: u64) {
    let mut account = svm.get_account(&address).unwrap();
    let mut state = spl_token::state::Account::unpack(&account.data).unwrap();
    state.amount = amount;
    if let COption::Some(rent) = state.is_native {
        account.lamports = rent + amount;
    }
    state.pack_into_slice(&mut account.data);
    svm.set_account(address, account).unwrap();
}

fn price_log_address(mint: Pubkey) -> Pubkey {
    pda(&[b"price", mint.as_ref()], &hive_vault::ID)
}

fn curve_address(base: Pubkey) -> Pubkey {
    pda(&[b"bonding-curve", base.as_ref()], &PUMP)
}

fn pool_authority(base: Pubkey) -> Pubkey {
    pda(&[b"pool-authority", base.as_ref()], &PUMP)
}

fn pool_address(base: Pubkey, quote: Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            b"pool",
            &[0, 0],
            pool_authority(base).as_ref(),
            base.as_ref(),
            quote.as_ref(),
        ],
        &PUMP_AMM,
    )
}

fn rw(address: Pubkey) -> AccountMeta {
    AccountMeta::new(address, false)
}

fn ro(address: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(address, false)
}

fn buy_data(disc: [u8; 8]) -> Vec<u8> {
    let mut bytes = disc.to_vec();
    bytes.resize(if disc == SWAP_BUY { 24 } else { 25 }, 0);
    bytes
}

#[test]
fn initialize_requires_upgrade_authority_and_rejects_freezable_hive() {
    let mut env = Env::uninitialized();
    let admin = env.admin.insecure_clone();
    let stranger = env.guardian.insecure_clone();
    expect_err(
        env.initialize(&stranger, true),
        HiveError::NotUpgradeAuthority,
    );
    assert!(env.svm.get_account(&env.config).is_none());
    let mut account = env.svm.get_account(&env.hive).unwrap();
    let mut mint = spl_token::state::Mint::unpack(&account.data).unwrap();
    mint.freeze_authority = COption::Some(stranger.pubkey());
    mint.pack_into_slice(&mut account.data);
    env.svm.set_account(env.hive, account.clone()).unwrap();
    expect_err(env.initialize(&admin, true), HiveError::UnsafeMint);
    mint.freeze_authority = COption::None;
    mint.pack_into_slice(&mut account.data);
    env.svm.set_account(env.hive, account).unwrap();
    env.initialize(&admin, true).unwrap();
    assert_eq!(env.config_account().admin, admin.pubkey());
    assert_eq!(env.config_account().pump_program, PUMP);
    assert_eq!(env.config_account().pump_amm_program, PUMP_AMM);
}

fn open_cycle(env: &mut Env, targets: &[Pubkey]) {
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    env.commit(&env.keeper.insecure_clone(), targets).unwrap();
}

#[test]
fn native_and_wrapped_sol_share_the_cap_and_wrap_instruction_is_gone() {
    let mut env = Env::new();
    set_token_amount(&mut env.svm, env.vault_wsol, SOL / 2);
    open_cycle(&mut env, &[]);
    let native = env.svm.get_balance(&env.vault).unwrap();
    let keeper = env.keeper.insecure_clone();
    let wrap_disc =
        anchor_lang::solana_program::hash::hash(b"global:wrap_sol").to_bytes()[..8].to_vec();
    let err = env.send(&keeper, vec![], wrap_disc, vec![]).unwrap_err();
    assert!(err.contains("InstructionFallbackNotFound"), "{err}");

    let fwd = env.forwarded(env.hive, NATIVE, PUMP, [SOL / 10, 1_000, SOL / 5, 0]);
    expect_err(
        env.send_buy_hive(0, MAIN_LEG, SOL / 10, 0, PUMP, buy_data(PUMP_BUY), fwd),
        HiveError::OverBudget,
    );
    assert_eq!(env.svm.get_balance(&env.vault), Some(native));
    assert_eq!(env.token_amount(&env.vault_wsol), SOL / 2);
    assert_eq!(env.cycle(0).sol_spent_main, 0);
    let fwd = env.forwarded(env.hive, NATIVE, PUMP, [SOL / 10, 1_000, SOL / 5, 0]);
    env.send_buy_hive(0, MAIN_LEG, 3 * SOL / 10, 0, PUMP, buy_data(PUMP_BUY), fwd)
        .unwrap();
    assert_eq!(env.svm.get_balance(&env.vault), Some(native - SOL / 10));
    assert_eq!(env.token_amount(&env.vault_wsol), 3 * SOL / 10);
    assert_eq!(env.cycle(0).sol_spent_main, 3 * SOL / 10);
}

#[test]
fn buy_hive_rejects_substitutes_duplicate_vault_and_hive_debit() {
    let mut env = Env::new();
    open_cycle(&mut env, &[]);
    env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    for (position, mint) in [(14, env.hive), (15, NATIVE)] {
        let other = Pubkey::new_unique();
        put_token_account(&mut env.svm, other, mint, env.vault);
        let mut fwd = env.forwarded(env.hive, NATIVE, PUMP, [0; 4]);
        fwd[position] = rw(other);
        expect_err(
            env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP, buy_data(PUMP_BUY), fwd),
            HiveError::BadVaultAccount,
        );
    }
    let mut fwd = env.forwarded(env.hive, NATIVE, PUMP, [0; 4]);
    fwd[6] = rw(env.vault);
    expect_err(
        env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP, buy_data(PUMP_BUY), fwd),
        HiveError::BadTradeAccounts,
    );
    let mut fwd = env.forwarded(env.hive, NATIVE, PUMP, [0; 4]);
    fwd.pop();
    expect_err(
        env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP, buy_data(PUMP_BUY), fwd),
        HiveError::BadTradeAccounts,
    );
    let fwd = env.forwarded(env.hive, NATIVE, PUMP, [0, 0, 0, 1]);
    expect_err(
        env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP, buy_data(PUMP_BUY), fwd),
        HiveError::BalanceWentDown,
    );
    assert_eq!(env.token_amount(&env.vault_hive), 1_000);
}

#[test]
fn routes_bind_program_discriminator_length_and_curve_state() {
    let mut env = Env::new();
    open_cycle(&mut env, &[]);
    for (program, disc, length) in [(PUMP_AMM, PUMP_BUY, 24), (PUMP, SWAP_BUY, 25)] {
        let mut data = disc.to_vec();
        data.resize(length, 0);
        let fwd = env.forwarded(env.hive, NATIVE, program, [0; 4]);
        expect_err(
            env.send_buy_hive(0, MAIN_LEG, 0, 0, program, data, fwd),
            HiveError::BadTradeRoute,
        );
    }
    expect_err(
        env.buy_hive(0, MAIN_LEG, 0, 0, 0, SWAP_BUY, PUMP_AMM),
        HiveError::BadTradeRoute,
    );
    for mut bytes in [buy_data(PUMP_BUY)[..24].to_vec(), buy_data(PUMP_BUY)] {
        if bytes.len() == 25 {
            bytes[24] = 2;
        }
        let fwd = env.forwarded(env.hive, NATIVE, PUMP, [0; 4]);
        expect_err(
            env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP, bytes, fwd),
            HiveError::BadTradeRoute,
        );
    }
    env.complete(env.hive, NATIVE);
    expect_err(
        env.buy_hive(0, MAIN_LEG, 0, 0, 0, PUMP_BUY, PUMP),
        HiveError::BadTradeRoute,
    );
    let pool = pool_address(env.hive, NATIVE).0;
    let other = Pubkey::new_unique();
    env.svm
        .set_account(other, env.svm.get_account(&pool).unwrap())
        .unwrap();
    let mut fwd = env.forwarded(env.hive, NATIVE, PUMP_AMM, [0; 4]);
    fwd[0] = rw(other);
    expect_err(
        env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP_AMM, buy_data(SWAP_BUY), fwd),
        HiveError::BadTradeAccounts,
    );
    let mut fwd = env.forwarded(env.hive, NATIVE, PUMP_AMM, [0; 4]);
    fwd.swap(7, 8);
    expect_err(
        env.send_buy_hive(0, MAIN_LEG, 0, 0, PUMP_AMM, buy_data(SWAP_BUY), fwd),
        HiveError::BadTradeAccounts,
    );

    let mut env = Env::uninitialized();
    env.initialize(&env.admin.insecure_clone(), false).unwrap();
    env.complete(env.hive, NATIVE);
    open_cycle(&mut env, &[]);
    expect_err(
        env.buy_hive(0, MAIN_LEG, 0, 0, 0, SWAP_BUY, PUMP_AMM),
        HiveError::BadTradeRoute,
    );
}

#[test]
fn mixed_routes_buy_hive_and_target_then_finalize() {
    let mut env = Env::new();
    let [curve_child, swap_child] = [env.children[0], env.children[1]];
    env.complete(env.hive, NATIVE);
    env.complete(swap_child, env.hive);
    open_cycle(&mut env, &[curve_child, swap_child]);
    assert_eq!(env.cycle(0).hive_ref, [BASE_RESERVE, SOL_RESERVE]);
    assert_eq!(env.cycle(0).target_refs[1], [BASE_RESERVE, HIVE_RESERVE]);

    let native = env.svm.get_balance(&env.vault).unwrap();
    env.buy_hive(0, MAIN_LEG, SOL, SOL / 2, 10_000, SWAP_BUY, PUMP_AMM)
        .unwrap();
    // Only the exact-in quote amount is wrapped (not the whole cap) and all of it is spent.
    assert_eq!(env.svm.get_balance(&env.vault), Some(native - SOL / 2));
    assert_eq!(env.token_amount(&env.vault_wsol), 0);
    assert_eq!(env.cycle(0).sol_spent_main, SOL / 2);
    for leg in 0..2 {
        env.buy_hive(0, leg, SOL / 10, SOL / 10, 2_000, SWAP_BUY, PUMP_AMM)
            .unwrap();
    }

    expect_overspend_rejected(
        env.buy_target_with(
            0,
            0,
            curve_child,
            2_000,
            SOL / 10,
            0,
            PUMP,
            [2_000, 100, 1, 0],
        ),
    );
    assert_eq!(env.token_amount(&env.vault_wsol), 0);
    env.buy_target(0, 0, curve_child, 2_000, 2_000, 100)
        .unwrap();
    env.buy_target_with(
        0,
        1,
        swap_child,
        2_000,
        0,
        100,
        PUMP_AMM,
        [2_000, 100, 0, 0],
    )
    .unwrap();
    env.burn_hive(0).unwrap();
    env.burn_target(0, 0, curve_child).unwrap();
    env.burn_target(0, 1, swap_child).unwrap();
    env.finalize(0).unwrap();
    assert!(env.cycle(0).finalized);
    assert_eq!(env.cycle(0).child_burned, [100, 100, 0]);
}

#[test]
fn burns_require_canonical_accounts_and_only_burn_outstanding_child() {
    let mut env = Env::new();
    let child = env.children[0];
    let child_ata = get_associated_token_address(&env.vault, &child);
    open_cycle(&mut env, &[child]);
    expect_err(env.burn_target(0, 0, child), HiveError::NothingToBurn);
    env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    env.buy_hive(0, 0, SOL / 10, SOL / 10, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    env.buy_target(0, 0, child, 1_000, 1_000, 50).unwrap();

    let signer = env.guardian.insecure_clone();
    let substitute = Pubkey::new_unique();
    let cycle = env.cycle_pda(0);
    put_token_account(&mut env.svm, substitute, env.hive, env.vault);
    let a = acc::BurnHive {
        config: env.config,
        cycle,
        vault: env.vault,
        hive_mint: env.hive,
        vault_hive: substitute,
        token_program: spl_token::ID,
    };
    expect_err(
        env.send(
            &signer,
            a.to_account_metas(None),
            ix::BurnHive {}.data(),
            vec![],
        ),
        HiveError::BadVaultAccount,
    );
    put_token_account(&mut env.svm, substitute, child, env.vault);
    let a = acc::BurnTarget {
        config: env.config,
        cycle,
        vault: env.vault,
        child_mint: child,
        vault_child: substitute,
        token_program: spl_token::ID,
    };
    expect_err(
        env.send(
            &signer,
            a.to_account_metas(None),
            ix::BurnTarget { index: 0 }.data(),
            vec![],
        ),
        HiveError::BadVaultAccount,
    );

    set_token_amount(&mut env.svm, child_ata, 73);
    let mut account = env.svm.get_account(&child).unwrap();
    let mut mint = spl_token::state::Mint::unpack(&account.data).unwrap();
    mint.supply = 73;
    mint.pack_into_slice(&mut account.data);
    env.svm.set_account(child, account).unwrap();
    env.burn_target(0, 0, child).unwrap();
    assert_eq!(env.token_amount(&child_ata), 23);
    assert_eq!(env.supply(&child), 23);
    assert_eq!(env.cycle(0).child_burned[0], 50);
    expect_err(env.burn_target(0, 0, child), HiveError::NothingToBurn);
}

#[test]
fn finalize_is_keeper_only_until_timeout() {
    let mut env = Env::new();
    let stranger = env.guardian.insecure_clone();
    open_cycle(&mut env, &[]);
    expect_err(env.finish(0, &stranger, false), HiveError::Unauthorized);
    env.warp(599);
    expect_err(env.finish(0, &stranger, false), HiveError::Unauthorized);
    env.warp(1);
    env.finish(0, &stranger, false).unwrap();
    env.warp(60);
    env.commit(&env.keeper.insecure_clone(), &[]).unwrap();
    env.finalize(1).unwrap();
}

#[test]
fn abandon_requires_admin_and_timeout_and_preserves_unburned_balances() {
    let mut env = Env::new();
    let child = env.children[0];
    let child_ata = get_associated_token_address(&env.vault, &child);
    let admin = env.admin.insecure_clone();
    let keeper = env.keeper.insecure_clone();
    open_cycle(&mut env, &[child]);
    env.buy_hive(0, MAIN_LEG, SOL / 10, SOL / 10, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    env.buy_hive(0, 0, SOL / 10, SOL / 10, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    env.buy_target(0, 0, child, 1_000, 600, 50).unwrap();
    expect_err(env.finish(0, &admin, true), HiveError::CycleActive);
    env.warp(600);
    expect_err(env.finish(0, &keeper, true), HiveError::Unauthorized);
    let native = env.svm.get_balance(&env.vault);
    let wrapped = env.token_amount(&env.vault_wsol);
    let hive = env.token_amount(&env.vault_hive);
    let children = env.token_amount(&child_ata);
    env.finish(0, &admin, true).unwrap();
    let cycle = env.cycle(0);
    assert!(cycle.finalized);
    assert_eq!(cycle.outcome, 2);
    assert_eq!(cycle.hive_burned, 0);
    assert_eq!(cycle.child_burned, [0; 3]);
    assert!(!env.config_account().open_cycle);
    assert_eq!(env.svm.get_balance(&env.vault), native);
    assert_eq!(env.token_amount(&env.vault_wsol), wrapped);
    assert_eq!(env.token_amount(&env.vault_hive), hive);
    assert_eq!(env.token_amount(&child_ata), children);
    env.warp(60);
    env.commit(&keeper, &[]).unwrap();
    env.burn_hive(1).unwrap();
}

#[test]
fn price_guards_reject_bad_fill_and_moved_market() {
    let mut env = Env::new();
    open_cycle(&mut env, &[]);
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL, SOL, 1, PUMP_BUY, PUMP),
        HiveError::Slippage,
    );
    assert_eq!(env.token_amount(&env.vault_hive), 0);
    let curve = curve_address(env.hive);
    let mut account = env.svm.get_account(&curve).unwrap();
    account.data[16..24].copy_from_slice(&(SOL_RESERVE * 2).to_le_bytes());
    env.svm.set_account(curve, account.clone()).unwrap();
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL, SOL, 5_000, PUMP_BUY, PUMP),
        HiveError::PriceMoved,
    );
    account.data[16..24].copy_from_slice(&(SOL_RESERVE * 3 / 2).to_le_bytes());
    env.svm.set_account(curve, account).unwrap();
    env.buy_hive(0, MAIN_LEG, SOL, SOL, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    assert_eq!(env.token_amount(&env.vault_hive), 1_000);
}

#[test]
fn anyone_can_unwrap_to_vault_during_an_open_cycle() {
    let mut env = Env::new();
    open_cycle(&mut env, &[]);
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    set_token_amount(&mut env.svm, env.vault_wsol, SOL);
    let native = env.svm.get_balance(&env.vault).unwrap();
    let wrapped_lamports = env.svm.get_balance(&env.vault_wsol).unwrap();
    let a = acc::UnwrapSol {
        config: env.config,
        vault: env.vault,
        vault_wsol: env.vault_wsol,
        token_program: spl_token::ID,
    };
    env.send(
        &stranger,
        a.to_account_metas(None),
        ix::UnwrapSol {}.data(),
        vec![],
    )
    .unwrap();
    assert_eq!(
        env.svm.get_balance(&env.vault),
        Some(native + wrapped_lamports)
    );
    assert_eq!(env.svm.get_balance(&env.vault_wsol).unwrap_or_default(), 0);
    assert!(env.config_account().open_cycle);
}

fn add_mint_supply(svm: &mut LiteSVM, mint: Pubkey, amount: u64) {
    let mut account = svm.get_account(&mint).unwrap();
    let mut state = spl_token::state::Mint::unpack(&account.data).unwrap();
    state.supply += amount;
    state.pack_into_slice(&mut account.data);
    svm.set_account(mint, account).unwrap();
}

#[test]
fn commit_rejects_target_freeze_authority_and_unsafe_token_2022_extension() {
    use anchor_spl::token_2022::spl_token_2022::{
        self as token_2022,
        extension::{
            permanent_delegate::PermanentDelegate, BaseStateWithExtensionsMut, ExtensionType,
            StateWithExtensionsMut,
        },
    };

    let mut env = Env::new();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let keeper = env.keeper.insecure_clone();
    let child = env.children[0];
    let mut account = env.svm.get_account(&child).unwrap();
    let mut mint = spl_token::state::Mint::unpack(&account.data).unwrap();
    mint.freeze_authority = COption::Some(keeper.pubkey());
    mint.pack_into_slice(&mut account.data);
    env.svm.set_account(child, account).unwrap();
    expect_err(env.commit(&keeper, &[child]), HiveError::UnsafeMint);

    let len = ExtensionType::try_calculate_account_len::<token_2022::state::Mint>(&[
        ExtensionType::PermanentDelegate,
    ])
    .unwrap();
    let mut data = vec![0; len];
    let mut mint =
        StateWithExtensionsMut::<token_2022::state::Mint>::unpack_uninitialized(&mut data).unwrap();
    mint.init_extension::<PermanentDelegate>(false)
        .unwrap()
        .delegate = Some(keeper.pubkey()).try_into().unwrap();
    mint.base.is_initialized = true;
    mint.init_account_type().unwrap();
    mint.pack_base();
    put_account(&mut env.svm, child, token_2022::ID, data, false);
    expect_err(env.commit(&keeper, &[child]), HiveError::UnsafeMint);

    let mut data = vec![0; token_2022::state::Mint::LEN];
    mint =
        StateWithExtensionsMut::<token_2022::state::Mint>::unpack_uninitialized(&mut data).unwrap();
    mint.base.is_initialized = true;
    mint.pack_base();
    put_account(&mut env.svm, child, token_2022::ID, data, false);
    env.commit(&keeper, &[child]).unwrap();
}

#[test]
fn swap_reference_uses_virtual_reserves_and_rejects_overflow() {
    let mut env = Env::new();
    env.complete(env.hive, NATIVE);
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let keeper = env.keeper.insecure_clone();
    let pool = pool_address(env.hive, NATIVE).0;
    let mut pool_account = env.svm.get_account(&pool).unwrap();
    pool_account.data[245..261].copy_from_slice(&i128::from(u64::MAX).to_le_bytes());
    env.svm.set_account(pool, pool_account.clone()).unwrap();
    expect_err(env.commit(&keeper, &[]), HiveError::Overflow);

    pool_account.data[245..261].copy_from_slice(&i128::from(SOL_RESERVE).to_le_bytes());
    env.svm.set_account(pool, pool_account.clone()).unwrap();
    env.commit(&keeper, &[]).unwrap();
    assert_eq!(env.cycle(0).hive_ref, [BASE_RESERVE, 2 * SOL_RESERVE]);
    pool_account.data[245..261].copy_from_slice(&i128::from(3 * SOL_RESERVE).to_le_bytes());
    env.svm.set_account(pool, pool_account).unwrap();
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL, SOL / 2, 1_000, SWAP_BUY, PUMP_AMM),
        HiveError::PriceMoved,
    );
}

#[test]
fn swap_cap_counts_existing_wrapped_sol_and_unsynced_deposits() {
    let mut env = Env::new();
    env.complete(env.hive, NATIVE);
    open_cycle(&mut env, &[]);
    let native = env.svm.get_balance(&env.vault).unwrap();
    let mut wsol = env.svm.get_account(&env.vault_wsol).unwrap();
    wsol.lamports += SOL;
    env.svm.set_account(env.vault_wsol, wsol).unwrap();
    let fwd = env.forwarded(env.hive, NATIVE, PUMP_AMM, [SOL, 10_000, 1, 0]);
    expect_overspend_rejected(env.send_buy_hive(0, MAIN_LEG, SOL, 0, PUMP_AMM, buy_data(SWAP_BUY), fwd));
    assert_eq!(env.svm.get_balance(&env.vault), Some(native));
    assert_eq!(env.token_amount(&env.vault_wsol), 0);
    assert_eq!(env.cycle(0).sol_spent_main, 0);

    // The exact-in amount may not exceed the per-call cap.
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL / 4, SOL / 2, 1_000, SWAP_BUY, PUMP_AMM),
        HiveError::OverBudget,
    );
    env.buy_hive(0, MAIN_LEG, SOL, SOL / 2, 1_000, SWAP_BUY, PUMP_AMM)
        .unwrap();
    // The pre-existing (synced) SOL stays wrapped; only SOL / 2 was wrapped and spent.
    assert_eq!(env.token_amount(&env.vault_wsol), SOL);
    assert_eq!(env.cycle(0).sol_spent_main, SOL / 2);
}

#[test]
fn target_fee_ata_rent_is_charged_to_the_sol_budget() {
    check_target_fee_ata_rent(spl_token::ID, 165);
    check_target_fee_ata_rent(spl_token_2022::ID, 170);
}

fn check_target_fee_ata_rent(token_program: Pubkey, size: usize) {
    let mut env = Env::uninitialized();
    let admin = env.admin.insecure_clone();
    if token_program == spl_token_2022::ID {
        let mut mint = env.svm.get_account(&env.hive).unwrap();
        mint.owner = token_program;
        env.svm.set_account(env.hive, mint).unwrap();
        let token = env.svm.get_account(&env.vault_hive).unwrap();
        env.vault_hive = get_associated_token_address_with_program_id(&env.vault, &env.hive, &token_program);
        env.svm.set_account(env.vault_hive, Account { owner: token_program, ..token }).unwrap();
    }
    env.initialize(&admin, true).unwrap();
    let child = env.children[0];
    open_cycle(&mut env, &[child]);
    env.buy_hive(0, 0, SOL / 10, SOL / 10, 1_000, PUMP_BUY, PUMP)
        .unwrap();
    let recipient = Pubkey::new_unique();
    let fee_ata = get_associated_token_address_with_program_id(&recipient, &env.hive, &token_program);
    let mut forwarded = env.forwarded(child, env.hive, PUMP, [500, 50, 0, 0]);
    forwarded[6] = ro(recipient);
    forwarded[7] = rw(fee_ata);
    let accounts = acc::BuyTarget {
        keeper: env.keeper.pubkey(),
        config: env.config,
        cycle: env.cycle_pda(0),
        vault: env.vault,
        vault_hive: env.vault_hive,
        vault_child: get_associated_token_address(&env.vault, &child),
        vault_wsol: env.vault_wsol,
        curve: curve_address(child),
        trade_program: PUMP,
        token_program: spl_token::ID,
    };
    let native = env.svm.get_balance(&env.vault).unwrap();
    let rent = env
        .svm
        .minimum_balance_for_rent_exemption(size);
    let mut buy = ix::BuyTarget {
        index: 0,
        max_hive_in: 500,
        max_sol: rent - 1,
        min_out: 50,
        data: buy_data(PUMP_BUY),
    };
    let keeper = env.keeper.insecure_clone();
    expect_err(
        env.send(
            &keeper,
            accounts.to_account_metas(None),
            buy.data(),
            forwarded.clone(),
        ),
        HiveError::OverBudget,
    );
    assert_eq!(env.svm.get_balance(&env.vault), Some(native));
    buy.max_sol = rent;
    env.send(
        &keeper,
        accounts.to_account_metas(None),
        buy.data(),
        forwarded,
    )
    .unwrap();
    assert_eq!(env.svm.get_balance(&fee_ata), Some(rent));
    assert_eq!(env.svm.get_account(&fee_ata).unwrap().data.len(), size);
    assert_eq!(env.svm.get_balance(&env.vault), Some(native - rent));
    assert_eq!(env.cycle(0).sol_spent_target[0], SOL / 10 + rent);
    assert_eq!(env.cycle(0).hive_for_target[0], 500);
}

/// Found on the devnet fork: the vault's own main-leg buy moved a thin curve past
/// max_price_move_bps, so the next leg of the same cycle failed with PriceMoved. The reference now
/// advances by the vault's own fill, so only movement made by others counts.
#[test]
fn own_fills_advance_the_price_reference() {
    let mut env = Env::new();
    open_cycle(&mut env, &[]);
    let curve = curve_address(env.hive);
    let mut account = env.svm.get_account(&curve).unwrap();
    account.data[8..16].copy_from_slice(&1_000_000u64.to_le_bytes());
    account.data[16..24].copy_from_slice(&SOL.to_le_bytes());
    env.svm.set_account(curve, account).unwrap();
    let cycle = env.cycle_pda(0);
    let mut cy = env.svm.get_account(&cycle).unwrap();
    cy.data[299..307].copy_from_slice(&1_000_000u64.to_le_bytes());
    cy.data[307..315].copy_from_slice(&SOL.to_le_bytes());
    env.svm.set_account(cycle, cy).unwrap();

    // Own buy moves spot price +125% (far beyond the 50% move limit).
    env.buy_hive(0, MAIN_LEG, SOL, SOL / 2, 333_334, PUMP_BUY, PUMP).unwrap();
    assert_eq!(env.cycle(0).hive_ref, [1_000_000 - 333_334, SOL + SOL / 2]);
    // The next buy in the same cycle is still allowed: nobody else moved the price.
    env.buy_hive(0, MAIN_LEG, SOL, SOL / 100, 4_400, PUMP_BUY, PUMP).unwrap();

    // An outside trade that moves the price beyond the limit is still rejected.
    let mut account = env.svm.get_account(&curve).unwrap();
    let quote = u64::from_le_bytes(account.data[16..24].try_into().unwrap());
    account.data[16..24].copy_from_slice(&(quote * 2).to_le_bytes());
    env.svm.set_account(curve, account).unwrap();
    expect_err(
        env.buy_hive(0, MAIN_LEG, SOL, SOL / 100, 1, PUMP_BUY, PUMP),
        HiveError::PriceMoved,
    );
}

/// Codex re-review: a negative PumpSwap virtual quote offset must lower the effective reserve
/// (the SDK adds it signed), not be clamped to zero.
#[test]
fn swap_reference_applies_negative_virtual_reserves() {
    let mut env = Env::new();
    env.complete(env.hive, NATIVE);
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    let keeper = env.keeper.insecure_clone();
    let pool = pool_address(env.hive, NATIVE).0;
    let mut pool_account = env.svm.get_account(&pool).unwrap();
    pool_account.data[245..261].copy_from_slice(&(-i128::from(SOL_RESERVE)).to_le_bytes());
    env.svm.set_account(pool, pool_account.clone()).unwrap();
    expect_err(env.commit(&keeper, &[]), HiveError::BadTradeAccounts);

    pool_account.data[245..261].copy_from_slice(&(-i128::from(SOL_RESERVE / 2)).to_le_bytes());
    env.svm.set_account(pool, pool_account).unwrap();
    env.commit(&keeper, &[]).unwrap();
    assert_eq!(env.cycle(0).hive_ref, [BASE_RESERVE, SOL_RESERVE / 2]);
}

fn set_curve_quote(env: &mut Env, mint: Pubkey, quote: u64) {
    let curve = curve_address(mint);
    let mut account = env.svm.get_account(&curve).unwrap();
    account.data[16..24].copy_from_slice(&quote.to_le_bytes());
    env.svm.set_account(curve, account).unwrap();
}

#[test]
fn price_samples_are_keeper_only_and_wrap_with_spacing() {
    let mut env = Env::new();
    let (keeper, guardian) = (env.keeper.insecure_clone(), env.guardian.insecure_clone());
    let mint = env.hive;
    expect_err(env.record_price(&guardian, mint), HiveError::Unauthorized);
    assert!(env.svm.get_account(&price_log_address(mint)).is_none());
    env.record_price(&keeper, mint).unwrap();
    env.warp(9);
    expect_err(env.record_price(&keeper, mint), HiveError::TooSoon);
    env.warp(1);
    env.record_price(&keeper, mint).unwrap();
    let start = env.price_log(mint).samples[0].ts;
    for i in 2..10 {
        env.warp(10);
        set_curve_quote(&mut env, mint, SOL_RESERVE + i);
        env.record_price(&keeper, mint).unwrap();
    }
    let log = env.price_log(mint);
    assert_eq!(log.mint, mint);
    assert_eq!(log.count, 8);
    assert_eq!(log.head, 2);
    assert_eq!(log.samples[0].ts, start + 80);
    assert_eq!(log.samples[1].ts, start + 90);
    assert_eq!(log.samples[1].base, BASE_RESERVE);
    assert_eq!(log.samples[1].quote, SOL_RESERVE + 9);
    assert_eq!(log.samples[2].ts, start + 20);
}

#[test]
fn commit_requires_fresh_samples_and_enforces_the_median_for_each_market() {
    let mut env = Env::uninitialized();
    let keeper = env.keeper.insecure_clone();
    let admin = env.admin.insecure_clone();
    let (hive, child) = (env.hive, env.children[0]);
    let mut p = params(keeper.pubkey(), env.guardian.pubkey());
    p.min_samples = 2;
    env.initialize_with(&admin, p).unwrap();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    env.complete(child, hive);

    expect_err(env.commit(&keeper, &[child]), HiveError::InsufficientSamples);
    env.record_price(&keeper, hive).unwrap();
    expect_err(env.commit(&keeper, &[child]), HiveError::InsufficientSamples);
    env.warp(61);
    env.record_price(&keeper, hive).unwrap();
    expect_err(env.commit(&keeper, &[child]), HiveError::InsufficientSamples);
    env.warp(10);
    env.record_price(&keeper, hive).unwrap();
    expect_err(env.commit(&keeper, &[child]), HiveError::InsufficientSamples);

    let quote_account = get_associated_token_address(&pool_address(child, hive).0, &hive);
    env.record_price(&keeper, child).unwrap();
    env.warp(10);
    set_token_amount(&mut env.svm, quote_account, 2 * HIVE_RESERVE);
    env.record_price(&keeper, child).unwrap();
    // A sample from the commit's own second does not count.
    expect_err(env.commit(&keeper, &[child]), HiveError::InsufficientSamples);
    env.warp(1);
    // The equally weighted median of the two ratios is 1.5 times the original price.
    set_token_amount(&mut env.svm, quote_account, 9 * HIVE_RESERVE / 4 + 1);
    expect_err(env.commit(&keeper, &[child]), HiveError::PriceMoved);
    set_token_amount(&mut env.svm, quote_account, 9 * HIVE_RESERVE / 4);

    // Three fresh HIVE samples, with the manipulated outlier recorded last.
    env.warp(10);
    set_curve_quote(&mut env, hive, 2 * SOL_RESERVE);
    env.record_price(&keeper, hive).unwrap();
    env.warp(1);
    expect_err(env.commit(&keeper, &[child]), HiveError::PriceMoved);
    set_curve_quote(&mut env, hive, SOL_RESERVE);
    env.commit(&keeper, &[child]).unwrap();
}

#[test]
fn commit_enforces_minimum_effective_quote_reserves() {
    let mut env = Env::uninitialized();
    let keeper = env.keeper.insecure_clone();
    let admin = env.admin.insecure_clone();
    let (hive, child) = (env.hive, env.children[0]);
    let mut p = params(keeper.pubkey(), env.guardian.pubkey());
    p.min_sol_liquidity = SOL_RESERVE;
    p.min_hive_liquidity = HIVE_RESERVE;
    env.initialize_with(&admin, p).unwrap();
    env.svm.airdrop(&env.vault, 4 * SOL).unwrap();
    set_curve_quote(&mut env, hive, SOL_RESERVE - 1);
    expect_err(env.commit(&keeper, &[child]), HiveError::LowLiquidity);
    set_curve_quote(&mut env, hive, SOL_RESERVE);
    set_curve_quote(&mut env, child, HIVE_RESERVE - 1);
    expect_err(env.commit(&keeper, &[child]), HiveError::LowLiquidity);
    set_curve_quote(&mut env, child, HIVE_RESERVE);
    env.commit(&keeper, &[child]).unwrap();
}

#[test]
fn buys_enforce_price_impact_in_the_quote_currency() {
    let mut env = Env::uninitialized();
    let admin = env.admin.insecure_clone();
    let (hive, child) = (env.hive, env.children[0]);
    let mut p = params(env.keeper.pubkey(), env.guardian.pubkey());
    p.max_impact_bps = 1;
    env.initialize_with(&admin, p).unwrap();
    set_curve_quote(&mut env, hive, 1_000 * SOL);
    // Child quote reserve 5e9 $HIVE units: at 1 bp one buy may spend at most 500_000.
    set_curve_quote(&mut env, child, 5_000_000_000);
    let vault_hive = env.vault_hive;
    set_token_amount(&mut env.svm, vault_hive, 4_000_000);
    add_mint_supply(&mut env.svm, hive, 4_000_000);
    open_cycle(&mut env, &[child]);

    let limit = SOL / 10;
    expect_err(
        env.buy_hive(0, MAIN_LEG, limit + 1, limit + 1, 10_000, PUMP_BUY, PUMP),
        HiveError::PriceImpact,
    );
    env.buy_hive(0, MAIN_LEG, limit, limit, 10_000, PUMP_BUY, PUMP)
        .unwrap();
    // Earmark $HIVE for the child slot so buy_target is limited by impact, not by the earmark.
    env.buy_hive(0, 0, limit, limit, 10_000, PUMP_BUY, PUMP)
        .unwrap();
    assert!(env.cycle(0).hive_for_target[0] > 500_001);
    expect_err(
        env.buy_target(0, 0, child, 500_001, 500_001, 10_000),
        HiveError::PriceImpact,
    );
    env.buy_target(0, 0, child, 500_000, 500_000, 10_000)
        .unwrap();
}

#[test]
fn fill_rejects_dust_and_rounds_the_slippage_floor_up() {
    let mut env = Env::new();
    open_cycle(&mut env, &[]);
    expect_err(
        env.buy_hive(0, MAIN_LEG, 4_000_000, 4_000_000, 4, PUMP_BUY, PUMP),
        HiveError::DustOrder,
    );
    expect_err(
        env.buy_hive(0, MAIN_LEG, 5_500_000, 5_500_000, 4, PUMP_BUY, PUMP),
        HiveError::Slippage,
    );
    env.buy_hive(0, MAIN_LEG, 5_500_000, 5_500_000, 5, PUMP_BUY, PUMP)
        .unwrap();
}
