//! Dripvault vault: pro-rata SOL redemption for an SPL / Token-2022 token.
//!
//! One instruction, no admin, no withdraw, no state.
//!
//! Every token mint has its own vault at PDA ["vault", mint]. The vault is a plain
//! system account that anyone can send SOL to (trading fees, revenue, donations).
//! The only way SOL leaves it is `redeem`:
//!
//!   holder burns `amount` tokens and receives
//!       floor( (vault_lamports - rent_minimum) * amount * (10000 - FEE_BPS) / (supply * 10000) )
//!   where `supply` is the mint's supply BEFORE the burn.
//!
//! The FEE_BPS share stays in the vault, so every redemption raises the SOL value
//! of each remaining token. Burn and payment happen in one transaction: either
//! both happen or neither does.
//!
//! Instruction data (18 bytes): [0] tag = 0, [1..9] amount u64 LE,
//!                              [9..17] min_lamports_out u64 LE, [17] vault bump
//! Accounts: 0 holder [signer, writable]   1 holder token account [writable]
//!           2 mint [writable]             3 vault PDA [writable]
//!           4 token program (Token or Token-2022)   5 system program
#![cfg_attr(target_os = "solana", no_std)]
#![allow(unexpected_cfgs)]

use pinocchio::{
    address::Address,
    cpi::{invoke, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    sysvars::{rent::Rent, Sysvar},
    AccountView, ProgramResult,
};

/// Redemption fee kept in the vault for remaining holders: 1%.
pub const FEE_BPS: u128 = 100;

pub const TOKEN_2022: Address = Address::new_from_array([
    6, 221, 246, 225, 238, 117, 143, 222, 24, 66, 93, 188, 228, 108, 205, 218, 182, 26, 252, 77,
    131, 185, 13, 39, 254, 189, 249, 40, 216, 161, 139, 252,
]);
pub const TOKEN: Address = Address::new_from_array([
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133,
    237, 95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
]);
pub const SYSTEM: Address = Address::new_from_array([0u8; 32]);

/// Custom errors (returned as ProgramError::Custom(n)).
#[repr(u32)]
pub enum E {
    BadData = 1,
    NotSigner = 2,
    BadTokenProgram = 3,
    BadMint = 4,
    BadVault = 5,
    ZeroAmount = 6,
    NothingToPay = 7,
    Slippage = 8,
    BadSystemProgram = 9,
}
#[inline(always)]
fn err(e: E) -> ProgramError {
    ProgramError::Custom(e as u32)
}

/// Pure payout math (also used by off-chain tests).
pub fn payout(vault_lamports: u64, rent_min: u64, amount: u64, supply: u64) -> u64 {
    if supply == 0 || amount == 0 || amount > supply || vault_lamports <= rent_min {
        return 0;
    }
    let avail = (vault_lamports - rent_min) as u128;
    // avail < 2^64 and amount < 2^64, so the product fits in u128; share <= avail.
    let share = avail * amount as u128 / supply as u128;
    (share * (10_000 - FEE_BPS) / 10_000) as u64
}

#[cfg(target_os = "solana")]
mod entry {
    pinocchio::program_entrypoint!(super::process, 6);
    pinocchio::no_allocator!();
    pinocchio::nostd_panic_handler!();
}

fn rd_u64(d: &[u8], o: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&d[o..o + 8]);
    u64::from_le_bytes(b)
}

pub fn process(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data.len() != 18 || data[0] != 0 {
        return Err(err(E::BadData));
    }
    let amount = rd_u64(data, 1);
    let min_out = rd_u64(data, 9);
    let bump = data[17];

    let [holder, holder_ta, mint, vault, token_program, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };

    if !holder.is_signer() {
        return Err(err(E::NotSigner));
    }
    let tp = token_program.address();
    if *tp != TOKEN_2022 && *tp != TOKEN {
        return Err(err(E::BadTokenProgram));
    }
    if *system_program.address() != SYSTEM {
        return Err(err(E::BadSystemProgram));
    }
    // Mint must be a real, initialized mint owned by that token program.
    if !mint.owned_by(tp) || mint.data_len() < 82 {
        return Err(err(E::BadMint));
    }
    let (supply, decimals) = {
        let d = mint.try_borrow()?;
        if d[45] != 1 {
            return Err(err(E::BadMint));
        }
        (rd_u64(&d, 36), d[44])
    };

    // Vault must be this mint's PDA and a plain system account.
    let bump_arr = [bump];
    let expected = Address::create_program_address(
        &[b"vault", mint.address().as_ref(), &bump_arr],
        program_id,
    )
    .map_err(|_| err(E::BadVault))?;
    if *vault.address() != expected || !vault.owned_by(&SYSTEM) || !vault.is_data_empty() {
        return Err(err(E::BadVault));
    }

    if amount == 0 {
        return Err(err(E::ZeroAmount));
    }
    let rent_min = Rent::get()?.try_minimum_balance(0)?;
    let vault_before = vault.lamports();
    let pay = payout(vault_before, rent_min, amount, supply);
    if pay == 0 {
        return Err(err(E::NothingToPay));
    }
    if pay < min_out {
        return Err(err(E::Slippage));
    }

    // 1) Burn the holder's tokens (BurnChecked = 15). The holder's signature is required by the
    //    token program; it also checks that holder_ta belongs to `mint` and holds >= amount.
    let mut burn_data = [0u8; 10];
    burn_data[0] = 15;
    burn_data[1..9].copy_from_slice(&amount.to_le_bytes());
    burn_data[9] = decimals;
    let burn_accs = [
        InstructionAccount::writable(holder_ta.address()),
        InstructionAccount::writable(mint.address()),
        InstructionAccount::readonly_signer(holder.address()),
    ];
    let burn_ix = InstructionView { program_id: tp, accounts: &burn_accs, data: &burn_data };
    invoke(&burn_ix, &[&*holder_ta, &*mint, &*holder])?;

    // Defence in depth: supply must have dropped by exactly `amount`.
    let supply_after = rd_u64(&mint.try_borrow()?, 36);
    if supply.checked_sub(amount) != Some(supply_after) {
        return Err(err(E::BadMint));
    }

    // 2) Pay the holder from the vault, signed by the vault PDA.
    let seeds = [Seed::from(b"vault"), Seed::from(mint.address().as_ref()), Seed::from(&bump_arr)];
    pinocchio_system::instructions::Transfer { from: vault, to: holder, lamports: pay }
        .invoke_signed(&[Signer::from(&seeds)])?;

    // On-chain evidence: amount burned, lamports paid, supply before, vault before, rent minimum.
    #[cfg(target_os = "solana")]
    unsafe {
        pinocchio::syscalls::sol_log_64_(amount, pay, supply, vault_before, rent_min);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn math() {
        // whole supply redeemed takes 99% of available; 1% remains
        assert_eq!(payout(1_000_000_000 + 890_880, 890_880, 1000, 1000), 990_000_000);
        assert_eq!(payout(890_880, 890_880, 1, 1), 0);
        assert_eq!(payout(10, 0, 0, 1), 0);
        assert_eq!(payout(10, 0, 2, 1), 0);
        // no overflow at extremes
        let p = payout(u64::MAX, 0, u64::MAX, u64::MAX);
        assert!(p <= u64::MAX / 100 * 99 + 100);
        // a redemption never lowers the SOL value of the tokens that remain
        for (v, amt, sup) in [(1_000_003u64, 10u64, 1000u64), (5_000_000_000, 999, 1000), (777, 1, 3)] {
            let p = payout(v, 0, amt, sup);
            let (va, sa) = ((v - p) as u128, (sup - amt) as u128);
            assert!(va * sup as u128 >= v as u128 * sa, "{} {} {}", v, amt, sup);
        }
    }
}
