//! Offline fixture for PumpSwap buy_exact_quote_in_v2.
//! Global config contains [input, output, extra quote debit, base debit].
use solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, program_error::ProgramError,
    pubkey::Pubkey,
};

#[path = "../../mock-token.rs"]
mod mock_token;
use mock_token::{amounts, token};

entrypoint!(process);

fn process(_: &Pubkey, a: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if a.len() != 17 || data.len() != 24 || !data.starts_with(&[194, 171, 28, 70, 104, 77, 91, 47])
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [input, output, extra_quote_debit, base_debit] = amounts(&a[2])?;
    let user = &a[1];
    let pool = &a[0];
    token(&a[10], 3, input, [&a[6], &a[8], user], &[])?;
    token(&a[10], 3, extra_quote_debit, [&a[6], &a[8], user], &[])?;
    token(&a[9], 3, base_debit, [&a[5], &a[7], user], &[])?;
    let (creator, bump) = {
        let data = pool.try_borrow_data()?;
        (<[u8; 32]>::try_from(&data[11..43]).unwrap(), [data[8]])
    };
    let seeds: &[&[u8]] = &[
        b"pool",
        &[0, 0],
        &creator,
        a[3].key.as_ref(),
        a[4].key.as_ref(),
        &bump,
    ];
    // The actual token transfers update the reserves read by the vault.
    token(&a[9], 3, output, [&a[7], &a[5], pool], &[seeds])
}
