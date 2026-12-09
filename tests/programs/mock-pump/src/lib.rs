//! Offline fixture for Pump buy_v2. Global contains [input, output, wSOL debit, base debit].
use solana_program::{
    account_info::AccountInfo,
    entrypoint,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::invoke,
    program_error::ProgramError,
    pubkey::Pubkey,
    system_instruction,
};

#[path = "../../mock-token.rs"]
mod mock_token;
use mock_token::{amounts, token};

entrypoint!(process);

fn process(program_id: &Pubkey, a: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if a.len() != 27
        || data.len() != 25
        || !data.starts_with(&[184, 23, 238, 97, 103, 197, 211, 61])
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [input, output, wsol_debit, base_debit] = amounts(&a[0])?;
    let user = &a[13];
    let curve = &a[10];
    if a[2].key == &solana_program::pubkey!("So11111111111111111111111111111111111111112") {
        if input != 0 {
            invoke(
                &system_instruction::transfer(user.key, curve.key, input),
                &[user.clone(), curve.clone(), a[24].clone()],
            )?;
        }
        token(&a[4], 3, wsol_debit, [&a[15], &a[12], user], &[])?;
    } else {
        token(&a[4], 3, input, [&a[15], &a[12], user], &[])?;
        if a[6].key != a[0].key {
            let metas = vec![
                AccountMeta::new(*user.key, true),
                AccountMeta::new(*a[7].key, false),
                AccountMeta::new_readonly(*a[6].key, false),
                AccountMeta::new_readonly(*a[2].key, false),
                AccountMeta::new_readonly(*a[24].key, false),
                AccountMeta::new_readonly(*a[4].key, false),
            ];
            invoke(
                &Instruction {
                    program_id: *a[5].key,
                    accounts: metas,
                    data: vec![1],
                },
                &[
                    user.clone(),
                    a[7].clone(),
                    a[6].clone(),
                    a[2].clone(),
                    a[24].clone(),
                    a[4].clone(),
                    a[5].clone(),
                ],
            )?;
        }
        // Unchecked fixture accounts let the test simulate a venue side effect.
        token(&a[4], 3, wsol_debit, [&a[17], &a[21], user], &[])?;
    }
    token(&a[3], 8, base_debit, [&a[14], &a[1], user], &[])?;
    let (authority, bump) = Pubkey::find_program_address(&[b"mint-auth"], program_id);
    if a[25].key != &authority {
        return Err(ProgramError::InvalidSeeds);
    }
    token(
        &a[3],
        7,
        output,
        [&a[1], &a[14], &a[25]],
        &[&[b"mint-auth", &[bump]]],
    )?;
    let mut reserves = curve.try_borrow_mut_data()?;
    let base = u64::from_le_bytes(reserves[8..16].try_into().unwrap());
    let quote = u64::from_le_bytes(reserves[16..24].try_into().unwrap());
    reserves[8..16].copy_from_slice(&base.saturating_sub(output).to_le_bytes());
    reserves[16..24].copy_from_slice(&quote.saturating_add(input).to_le_bytes());
    Ok(())
}
