pub mod constants;
pub mod error;
pub mod instruction;
pub mod processor;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint_impl {
    use solana_program::{
        account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, pubkey::Pubkey,
    };

    entrypoint!(process_instruction);

    pub fn process_instruction(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        instruction_data: &[u8],
    ) -> ProgramResult {
        crate::processor::process_instruction(program_id, accounts, instruction_data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::AccountConfig;
    use solana_program::{account_info::AccountInfo, program_error::ProgramError, pubkey::Pubkey};

    fn base_config(owner: Pubkey, keeper: Pubkey) -> AccountConfig {
        AccountConfig {
            discriminator: state::ACCOUNT_DISCRIMINATOR,
            owner,
            custody_pda: Pubkey::new_unique(),
            custody_bump: 254,
            bump: 253,
            keeper,
            delegation_expires_at: 2_000_000_000,
            paused: false,
            policy_version: 2,
            account_revision: 3,
            max_notional_quote_atomic: 20_000_000,
            max_slippage_bps: 150,
            next_auth_nonce: 7,
            allowed_usdc_mint: Pubkey::new_unique(),
            allowed_wsol_mint: Pubkey::new_unique(),
            allowed_perp_collateral_mint: Pubkey::new_unique(),
            allowed_perp_canonical_mint: Pubkey::new_unique(),
            allowed_perp_market: Pubkey::new_unique(),
            custody_trader_account: Pubkey::new_unique(),
            owner_deposited_usdc: 0,
            owner_deposited_fake_usdc: 0,
            keeper_deployed_spot_usdc: 0,
            keeper_deployed_perp_collateral: 0,
            keeper_open_short_quote_notional: 0,
        }
    }

    #[test]
    fn pack_roundtrip_and_order_bytes() {
        let cfg = base_config(Pubkey::new_unique(), Pubkey::new_unique());
        let mut buf = vec![0u8; AccountConfig::LEN];
        cfg.pack_into(&mut buf).unwrap();
        let unpacked = AccountConfig::unpack_checked(&buf).unwrap();
        assert_eq!(cfg, unpacked);

        let pkt = processor::encode_phoenix_ioc_market_order(1, 3, 148_005, false);
        assert_eq!(pkt.len(), 65);
        assert_eq!(pkt[8], 2);
        assert_eq!(pkt[9], 1);
        assert_eq!(pkt[63], 0);

        let reduce_pkt = processor::encode_phoenix_ioc_market_order(0, 3, 152_005, true);
        assert_eq!(reduce_pkt[63], 128);
    }

    #[test]
    fn keeper_delegation_guards_and_owner_override() {
        let owner = Pubkey::new_unique();
        let keeper = Pubkey::new_unique();
        let attacker = Pubkey::new_unique();
        let mut cfg = base_config(owner, keeper);

        let mut owner_lamports = 0u64;
        let mut keeper_lamports = 0u64;
        let mut attacker_lamports = 0u64;
        let mut owner_data = [];
        let mut keeper_data = [];
        let mut attacker_data = [];
        let sys = Pubkey::default();

        let owner_info = AccountInfo::new(&owner, true, false, &mut owner_lamports, &mut owner_data, &sys, false, 0);
        let keeper_info = AccountInfo::new(&keeper, true, false, &mut keeper_lamports, &mut keeper_data, &sys, false, 0);
        let attacker_info = AccountInfo::new(&attacker, true, false, &mut attacker_lamports, &mut attacker_data, &sys, false, 0);

        // Stale policy version rejected
        assert_eq!(
            processor::verify_venue_actor(&mut cfg, &keeper_info, 1_900_000_000, 1, 3, 7),
            Err(ProgramError::Custom(error::VidaError::StalePolicyVersion as u32))
        );
        // Stale account revision rejected
        assert_eq!(
            processor::verify_venue_actor(&mut cfg, &keeper_info, 1_900_000_000, 2, 2, 7),
            Err(ProgramError::Custom(error::VidaError::StaleAccountRevision as u32))
        );
        // Expired keeper rejected
        assert_eq!(
            processor::verify_venue_actor(&mut cfg, &keeper_info, 2_000_000_001, 2, 3, 7),
            Err(ProgramError::Custom(error::VidaError::DelegationExpired as u32))
        );
        // Attacker rejected
        assert_eq!(
            processor::verify_venue_actor(&mut cfg, &attacker_info, 1_900_000_000, 2, 3, 7),
            Err(ProgramError::Custom(error::VidaError::UnauthorizedActor as u32))
        );
        // Valid keeper succeeds & increments nonce 7 -> 8
        assert!(processor::verify_venue_actor(&mut cfg, &keeper_info, 1_900_000_000, 2, 3, 7).is_ok());
        assert_eq!(cfg.next_auth_nonce, 8);
        // Replayed nonce 7 rejected
        assert_eq!(
            processor::verify_venue_actor(&mut cfg, &keeper_info, 1_900_000_000, 2, 3, 7),
            Err(ProgramError::Custom(error::VidaError::ReplayedAuthorization as u32))
        );
        // Owner pause blocks keeper, while owner recovery STILL succeeds
        cfg.paused = true;
        assert_eq!(
            processor::verify_venue_actor(&mut cfg, &keeper_info, 1_900_000_000, 2, 3, 8),
            Err(ProgramError::Custom(error::VidaError::AccountPaused as u32))
        );
        assert!(processor::verify_venue_actor(&mut cfg, &owner_info, 2_500_000_000, 2, 3, 8).is_ok());
        // Keeper cannot pass owner-only check
        assert_eq!(
            processor::verify_owner_only(&cfg, &keeper_info),
            Err(ProgramError::Custom(error::VidaError::UnauthorizedActor as u32))
        );
    }

    #[test]
    fn perp_price_and_amount_bounds() {
        let cfg = base_config(Pubkey::new_unique(), Pubkey::new_unique());
        // Valid 3 lots short at 148_005 ticks vs 149_500 ref (within 150 bps) = $4.44 <= $20 cap
        assert!(processor::validate_perp_order_bounds(&cfg, 1, 3, 148_005, 149_500, 150).is_ok());
        // Over-slippage bps rejected
        assert_eq!(
            processor::validate_perp_order_bounds(&cfg, 1, 3, 148_005, 149_500, 200),
            Err(ProgramError::Custom(error::VidaError::InvalidSlippageBound as u32))
        );
        // Crushed price 140_000 rejected vs 149_500 ref with 150 bps
        assert_eq!(
            processor::validate_perp_order_bounds(&cfg, 1, 3, 140_000, 149_500, 150),
            Err(ProgramError::Custom(error::VidaError::PriceBoundViolation as u32))
        );
        // Notional 20 lots * 150_000 * 10 = 30_000_000 > 20_000_000 cap rejected
        assert_eq!(
            processor::validate_perp_order_bounds(&cfg, 1, 20, 150_000, 150_000, 150),
            Err(ProgramError::Custom(error::VidaError::AmountLimitExceeded as u32))
        );
        // Keeper owner-policy swap min_out calculation at 150_000 ticks ($150/SOL)
        let fair_out = processor::compute_owner_policy_swap_min_out(15_000_000, 150_000, 150, true).unwrap();
        // 15_000_000 * 1_000_000 / 150_000 = 100_000_000 lamports * 0.985 = 98_500_000
        assert_eq!(fair_out, 98_500_000);
    }
}
