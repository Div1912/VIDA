use borsh::{BorshDeserialize, BorshSerialize};
use solana_program::pubkey::Pubkey;

#[derive(BorshSerialize, BorshDeserialize, Debug, Clone, PartialEq, Eq)]
pub enum VidaInstruction {
    InitializeAccount {
        keeper: Pubkey,
        delegation_expires_at: i64,
        max_notional_quote_atomic: u64,
        max_slippage_bps: u16,
        allowed_usdc_mint: Pubkey,
        allowed_wsol_mint: Pubkey,
        allowed_perp_collateral_mint: Pubkey,
        allowed_perp_canonical_mint: Pubkey,
        allowed_perp_market: Pubkey,
        custody_trader_account: Pubkey,
    },
    UpdatePolicy {
        new_max_notional_quote_atomic: u64,
        new_max_slippage_bps: u16,
    },
    SetKeeper {
        new_keeper: Pubkey,
        new_expires_at: i64,
    },
    SetPaused {
        paused: bool,
    },
    OwnerDepositSpl {
        amount: u64,
    },
    OwnerWithdrawSpl {
        amount: u64,
    },
    ExecutePhoenixDeposit {
        amount: u64,
        auth_nonce: u64,
        policy_version: u32,
        account_revision: u32,
    },
    ExecutePhoenixOrder {
        side: u8,
        num_base_lots: u64,
        price_in_ticks: u64,
        reduce_only: bool,
        expected_ref_ticks: u64,
        requested_slippage_bps: u16,
        auth_nonce: u64,
        policy_version: u32,
        account_revision: u32,
    },
    ExecutePhoenixWithdrawToCustody {
        amount: u64,
        auth_nonce: u64,
        policy_version: u32,
        account_revision: u32,
    },
    ExecuteJupiterSwap {
        input_amount: u64,
        min_out_amount: u64,
        expected_input_mint: Pubkey,
        expected_output_mint: Pubkey,
        auth_nonce: u64,
        policy_version: u32,
        account_revision: u32,
        swap_ix_data: Vec<u8>,
    },
}
