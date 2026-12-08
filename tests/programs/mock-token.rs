//! Shared CPI helpers for the offline venue fixtures.
use solana_program::{
    account_info::AccountInfo,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    program_error::ProgramError,
};

pub fn amounts<const N: usize>(global: &AccountInfo) -> Result<[u64; N], ProgramError> {
    let data = global.try_borrow_data()?;
    if data.len() != N * 8 {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(std::array::from_fn(|i| {
        u64::from_le_bytes(data[i * 8..(i + 1) * 8].try_into().unwrap())
    }))
}

pub fn token<'info>(
    program: &AccountInfo<'info>,
    tag: u8,
    amount: u64,
    accounts: [&AccountInfo<'info>; 3],
    seeds: &[&[&[u8]]],
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let [first, second, authority] = accounts;
    let mut data = vec![tag];
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: *program.key,
        accounts: vec![
            AccountMeta::new(*first.key, false),
            AccountMeta::new(*second.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[
            first.clone(),
            second.clone(),
            authority.clone(),
            program.clone(),
        ],
        seeds,
    )
}
