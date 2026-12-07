use borsh::{BorshDeserialize, BorshSerialize};
use solana_program::{program_error::ProgramError, pubkey::Pubkey};

use crate::error::VidaError;

pub const ACCOUNT_DISCRIMINATOR: [u8; 8] = *b"VIDAACCT";
pub const MAX_ALLOWED_SLIPPAGE_BPS: u16 = 1_000;

#[derive(BorshSerialize, BorshDeserialize, Debug, Clone, PartialEq, Eq)]
pub struct AccountConfig {
    pub discriminator: [u8; 8],
    pub owner: Pubkey,
    pub custody_pda: Pubkey,
    pub custody_bump: u8,
    pub bump: u8,
    pub keeper: Pubkey,
    pub delegation_expires_at: i64,
    pub paused: bool,
    pub policy_version: u32,
    pub account_revision: u32,
    pub max_notional_quote_atomic: u64,
    pub max_slippage_bps: u16,
    pub next_auth_nonce: u64,
    pub allowed_usdc_mint: Pubkey,
    pub allowed_wsol_mint: Pubkey,
    pub allowed_perp_collateral_mint: Pubkey,
    pub allowed_perp_canonical_mint: Pubkey,
    pub allowed_perp_market: Pubkey,
    pub custody_trader_account: Pubkey,
    pub owner_deposited_usdc: u64,
    pub owner_deposited_fake_usdc: u64,
    pub keeper_deployed_spot_usdc: u64,
    pub keeper_deployed_perp_collateral: u64,
    pub keeper_open_short_quote_notional: u64,
}

impl AccountConfig {
    pub const LEN: usize = 8  // discriminator
        + 32 // owner
        + 32 // custody_pda
        + 1  // custody_bump
        + 1  // bump
        + 32 // keeper
        + 8  // delegation_expires_at
        + 1  // paused
        + 4  // policy_version
        + 4  // account_revision
        + 8  // max_notional_quote_atomic
        + 2  // max_slippage_bps
        + 8  // next_auth_nonce
        + 32 // allowed_usdc_mint
        + 32 // allowed_wsol_mint
        + 32 // allowed_perp_collateral_mint
        + 32 // allowed_perp_canonical_mint
        + 32 // allowed_perp_market
        + 32 // custody_trader_account
        + 8  // owner_deposited_usdc
        + 8  // owner_deposited_fake_usdc
        + 8  // keeper_deployed_spot_usdc
        + 8  // keeper_deployed_perp_collateral
        + 8; // keeper_open_short_quote_notional

    pub fn unpack_checked(data: &[u8]) -> Result<Self, ProgramError> {
        if data.len() != Self::LEN || data[..8] != ACCOUNT_DISCRIMINATOR {
            return Err(VidaError::InvalidAccountState.into());
        }
        Self::try_from_slice(data).map_err(|_| VidaError::InvalidAccountState.into())
    }

    pub fn pack_into(&self, dst: &mut [u8]) -> Result<(), ProgramError> {
        if dst.len() != Self::LEN {
            return Err(VidaError::InvalidAccountState.into());
        }
        let encoded = borsh::to_vec(self).map_err(|_| VidaError::InvalidAccountState)?;
        if encoded.len() != Self::LEN {
            return Err(VidaError::InvalidAccountState.into());
        }
        dst.copy_from_slice(&encoded);
        Ok(())
    }
}
