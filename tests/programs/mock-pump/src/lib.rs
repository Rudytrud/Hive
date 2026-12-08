//! Minimal Pump stand-in for tests. Data: disc(8) | mode u8 | amount_out u64 | amount_in u64.
//! mode 0: take `amount_in` lamports from accounts[0] (the signer) into accounts[1], mint `amount_out`
//!         of accounts[2] into accounts[3]. accounts: payer, pool, mint, dest, mint_auth, token_prog, system_prog
//! mode 1: move `amount_in` tokens from accounts[1] (authority accounts[0]) to accounts[2], mint
//!         `amount_out` of accounts[3] into accounts[4]. accounts: payer, src, pool_tokens, mint, dest, mint_auth, token_prog
use solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed}, program_error::ProgramError, pubkey::Pubkey, system_instruction,
};

entrypoint!(process);

pub const MINT_AUTH_SEED: &[u8] = b"mint-auth";

fn token_ix(prog: &Pubkey, tag: u8, amount: u64, metas: Vec<AccountMeta>) -> Instruction {
    let mut data = vec![tag];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction { program_id: *prog, accounts: metas, data }
}

fn process(program_id: &Pubkey, a: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() < 25 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let mode = data[8];
    let out = u64::from_le_bytes(data[9..17].try_into().unwrap());
    let inp = u64::from_le_bytes(data[17..25].try_into().unwrap());
    let (auth, bump) = Pubkey::find_program_address(&[MINT_AUTH_SEED], program_id);
    let seeds: &[&[u8]] = &[MINT_AUTH_SEED, &[bump]];
    let (mint, dest, mint_auth, tok) = match mode {
        0 => {
            invoke(&system_instruction::transfer(a[0].key, a[1].key, inp), &[a[0].clone(), a[1].clone(), a[6].clone()])?;
            (&a[2], &a[3], &a[4], &a[5])
        }
        1 => {
            let ix = token_ix(a[6].key, 3, inp, vec![
                AccountMeta::new(*a[1].key, false),
                AccountMeta::new(*a[2].key, false),
                AccountMeta::new_readonly(*a[0].key, true),
            ]);
            invoke(&ix, &[a[1].clone(), a[2].clone(), a[0].clone(), a[6].clone()])?;
            (&a[3], &a[4], &a[5], &a[6])
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    };
    if *mint_auth.key != auth {
        return Err(ProgramError::InvalidSeeds);
    }
    let ix = token_ix(tok.key, 7, out, vec![
        AccountMeta::new(*mint.key, false),
        AccountMeta::new(*dest.key, false),
        AccountMeta::new_readonly(auth, true),
    ]);
    invoke_signed(&ix, &[mint.clone(), dest.clone(), mint_auth.clone(), tok.clone()], &[seeds])
}
