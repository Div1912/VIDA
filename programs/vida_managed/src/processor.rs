use borsh::BorshDeserialize;
use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    msg,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction, system_program,
    sysvar::Sysvar,
};

use crate::{
    constants::{
        EMBER_DISC_DEPOSIT, EMBER_DISC_WITHDRAW, EMBER_PROGRAM_ID, JUPITER_V6_PROGRAM_ID,
        PERP_ASSET_MAP_DISCRIMINATOR, PHOENIX_DISC_DEPOSIT_FUNDS, PHOENIX_DISC_PLACE_MARKET_ORDER,
        PHOENIX_DISC_WITHDRAW_FUNDS, PHOENIX_ETERNAL_PROGRAM_ID, SPL_TOKEN_PROGRAM_ID,
    },
    error::VidaError,
    instruction::VidaInstruction,
    state::{AccountConfig, ACCOUNT_DISCRIMINATOR, MAX_ALLOWED_SLIPPAGE_BPS},
};

/// Reads the canonical SOL/perp mark price in ticks directly from the Phoenix
/// `PerpAssetMap` account (`slotsUsed @ 24`, entry stride `1584 @ 48`,
/// `markPrice.price.ticks @ base+40`, `staticMarketParams.marketAccount @ base+920`).
pub fn read_trusted_perp_mark_ticks(
    perp_asset_map_info: &AccountInfo,
    expected_market: &Pubkey,
) -> Result<u64, ProgramError> {
    if *perp_asset_map_info.owner != PHOENIX_ETERNAL_PROGRAM_ID {
        return Err(VidaError::InvalidVenueMarketOrTrader.into());
    }
    let data = perp_asset_map_info.try_borrow_data()?;
    if data.len() < 48 + 1584 || data[0..8] != PERP_ASSET_MAP_DISCRIMINATOR {
        return Err(VidaError::InvalidVenueMarketOrTrader.into());
    }
    let slots_used = u32::from_le_bytes(
        data[24..28]
            .try_into()
            .map_err(|_| ProgramError::from(VidaError::InvalidVenueMarketOrTrader))?,
    ) as usize;
    let entry_stride = 1584usize;
    let max_entries = (data.len() - 48) / entry_stride;
    let count = slots_used.min(max_entries).min(64);
    for i in 0..count {
        let base = 48 + i * entry_stride;
        // ASSET_MAP_VARIANT_PERP == 0 at final byte of 1568-byte value (base + 16 + 1567)
        if data[base + 1583] != 0 {
            continue;
        }
        let mkt = Pubkey::new_from_array(
            data[base + 920..base + 952]
                .try_into()
                .map_err(|_| ProgramError::from(VidaError::InvalidVenueMarketOrTrader))?,
        );
        if mkt == *expected_market {
            let mark_ticks = u64::from_le_bytes(
                data[base + 40..base + 48]
                    .try_into()
                    .map_err(|_| ProgramError::from(VidaError::InvalidVenueMarketOrTrader))?,
            );
            if mark_ticks == 0 {
                return Err(VidaError::PriceBoundViolation.into());
            }
            return Ok(mark_ticks);
        }
    }
    Err(VidaError::InvalidVenueMarketOrTrader.into())
}

/// Computes owner-policy minimum swap output floor from the on-chain Phoenix mark price
/// (ticks = $0.001/SOL) and AccountConfig `max_slippage_bps`:
/// - USDC (1e6) -> WSOL (1e9): fair_lamports = input_usdc * 1_000_000 / mark_ticks
/// - WSOL (1e9) -> USDC (1e6): fair_usdc     = input_lamports * mark_ticks / 1_000_000
pub fn compute_owner_policy_swap_min_out(
    input_amount: u64,
    mark_ticks: u64,
    max_slippage_bps: u16,
    usdc_to_wsol: bool,
) -> Result<u64, ProgramError> {
    if mark_ticks == 0 || max_slippage_bps > MAX_ALLOWED_SLIPPAGE_BPS {
        return Err(VidaError::PriceBoundViolation.into());
    }
    let fair_out: u128 = if usdc_to_wsol {
        (input_amount as u128)
            .checked_mul(1_000_000u128)
            .ok_or(VidaError::ArithmeticOverflow)?
            / (mark_ticks as u128)
    } else {
        (input_amount as u128)
            .checked_mul(mark_ticks as u128)
            .ok_or(VidaError::ArithmeticOverflow)?
            / 1_000_000u128
    };
    let min_out = fair_out
        .checked_mul(10_000u128 - max_slippage_bps as u128)
        .ok_or(VidaError::ArithmeticOverflow)?
        / 10_000u128;
    u64::try_from(min_out.max(1)).map_err(|_| ProgramError::from(VidaError::ArithmeticOverflow))
}

pub fn parse_spl_token_account(
    acc: &AccountInfo,
) -> Result<(Pubkey, Pubkey, u64), ProgramError> {
    if *acc.owner != SPL_TOKEN_PROGRAM_ID {
        return Err(VidaError::InvalidTokenAccountOwner.into());
    }
    let data = acc.try_borrow_data()?;
    if data.len() < 165 || data[108] == 0 {
        return Err(VidaError::InvalidAccountState.into());
    }
    let mint = Pubkey::new_from_array(
        data[0..32]
            .try_into()
            .map_err(|_| ProgramError::from(VidaError::InvalidAccountState))?,
    );
    let owner = Pubkey::new_from_array(
        data[32..64]
            .try_into()
            .map_err(|_| ProgramError::from(VidaError::InvalidAccountState))?,
    );
    let amount = u64::from_le_bytes(
        data[64..72]
            .try_into()
            .map_err(|_| ProgramError::from(VidaError::InvalidAccountState))?,
    );
    Ok((mint, owner, amount))
}

pub fn load_verified_config(
    program_id: &Pubkey,
    config_info: &AccountInfo,
) -> Result<AccountConfig, ProgramError> {
    if *config_info.owner != *program_id {
        return Err(VidaError::InvalidAccountState.into());
    }
    let data = config_info.try_borrow_data()?;
    let config = AccountConfig::unpack_checked(&data)?;
    let (expected_config, expected_bump) =
        Pubkey::find_program_address(&[b"vida_account", config.owner.as_ref()], program_id);
    if expected_config != *config_info.key || expected_bump != config.bump {
        return Err(VidaError::InvalidSeeds.into());
    }
    let (expected_custody, expected_custody_bump) =
        Pubkey::find_program_address(&[b"vida_custody", config.owner.as_ref()], program_id);
    if expected_custody != config.custody_pda || expected_custody_bump != config.custody_bump {
        return Err(VidaError::InvalidSeeds.into());
    }
    Ok(config)
}

pub fn verify_owner_only(
    config: &AccountConfig,
    owner_info: &AccountInfo,
) -> Result<(), ProgramError> {
    if !owner_info.is_signer || *owner_info.key != config.owner {
        return Err(VidaError::UnauthorizedActor.into());
    }
    Ok(())
}

/// Validates owner OR scoped non-paused, non-expired, revision-matched, non-replayed keeper.
/// Owner actions bypass `paused`, keeper expiry, and keeper revocation for guaranteed unilateral recovery.
pub fn verify_venue_actor(
    config: &mut AccountConfig,
    actor_info: &AccountInfo,
    now_unix_ts: i64,
    expected_policy_version: u32,
    expected_account_revision: u32,
    auth_nonce: u64,
) -> Result<(), ProgramError> {
    if !actor_info.is_signer {
        return Err(VidaError::UnauthorizedActor.into());
    }

    let is_owner = *actor_info.key == config.owner;
    if !is_owner {
        if config.keeper == Pubkey::default() || *actor_info.key != config.keeper {
            return Err(VidaError::UnauthorizedActor.into());
        }
        if config.paused {
            return Err(VidaError::AccountPaused.into());
        }
        if config.delegation_expires_at <= 0 || now_unix_ts > config.delegation_expires_at {
            return Err(VidaError::DelegationExpired.into());
        }
        if expected_policy_version != config.policy_version {
            return Err(VidaError::StalePolicyVersion.into());
        }
        if expected_account_revision != config.account_revision {
            return Err(VidaError::StaleAccountRevision.into());
        }
    }

    if auth_nonce != config.next_auth_nonce {
        return Err(VidaError::ReplayedAuthorization.into());
    }
    config.next_auth_nonce = config
        .next_auth_nonce
        .checked_add(1)
        .ok_or(VidaError::ArithmeticOverflow)?;
    Ok(())
}

pub fn validate_perp_order_bounds(
    config: &AccountConfig,
    side: u8,
    num_base_lots: u64,
    price_in_ticks: u64,
    expected_ref_ticks: u64,
    requested_slippage_bps: u16,
) -> Result<(), ProgramError> {
    if side > 1 || num_base_lots == 0 || price_in_ticks == 0 || expected_ref_ticks == 0 {
        return Err(VidaError::InvalidInstructionData.into());
    }
    if requested_slippage_bps > config.max_slippage_bps {
        return Err(VidaError::InvalidSlippageBound.into());
    }

    // SOL-PERP: 1 baseLot = 0.01 SOL, 1 tick = $0.001 => 1 baseLot * 1 tick = 10 quoteAtomic ($0.00001).
    let notional_quote_atomic = (num_base_lots as u128)
        .checked_mul(price_in_ticks as u128)
        .and_then(|v| v.checked_mul(10))
        .ok_or(VidaError::ArithmeticOverflow)?;
    if notional_quote_atomic > config.max_notional_quote_atomic as u128 {
        return Err(VidaError::AmountLimitExceeded.into());
    }

    let bps = requested_slippage_bps as u128;
    let ref_ticks = expected_ref_ticks as u128;
    if side == 1 {
        // SHORT (Ask): limit price cannot fall below ref_ticks * (10_000 - bps) / 10_000
        let min_ticks = ref_ticks
            .checked_mul(10_000u128 - bps)
            .ok_or(VidaError::ArithmeticOverflow)?
            / 10_000u128;
        if (price_in_ticks as u128) < min_ticks {
            return Err(VidaError::PriceBoundViolation.into());
        }
    } else {
        // LONG (Bid): limit price cannot exceed ceil(ref_ticks * (10_000 + bps) / 10_000)
        let max_ticks = (ref_ticks
            .checked_mul(10_000u128 + bps)
            .ok_or(VidaError::ArithmeticOverflow)?
            + 9_999u128)
            / 10_000u128;
        if (price_in_ticks as u128) > max_ticks {
            return Err(VidaError::PriceBoundViolation.into());
        }
    }
    Ok(())
}

pub fn encode_phoenix_ioc_market_order(
    side: u8,
    num_base_lots: u64,
    price_in_ticks: u64,
    reduce_only: bool,
) -> Vec<u8> {
    let mut out = Vec::with_capacity(65);
    out.extend_from_slice(&PHOENIX_DISC_PLACE_MARKET_ORDER);
    out.push(2u8); // OrderPacket::ImmediateOrCancel variant
    out.push(side); // 0 = Bid, 1 = Ask
    out.push(1u8); // Option::Some(priceInTicks)
    out.extend_from_slice(&price_in_ticks.to_le_bytes());
    out.extend_from_slice(&num_base_lots.to_le_bytes());
    out.push(0u8); // Option::None(numQuoteLots)
    out.extend_from_slice(&num_base_lots.to_le_bytes()); // minBaseLotsToFill
    out.extend_from_slice(&0u64.to_le_bytes()); // minQuoteLotsToFill
    out.push(0u8); // SelfTradeBehavior::Abort
    out.push(0u8); // Option::None(matchLimit)
    out.extend_from_slice(&0u128.to_le_bytes()); // clientOrderId
    out.push(0u8); // Option::None(lastValidSlot)
    out.push(if reduce_only { 128u8 } else { 0u8 }); // OrderFlags::ReduceOnly = 128
    out.push(0u8); // cancelExisting = false
    out
}

fn forward_account_metas(
    accounts: &[AccountInfo],
    custody_pda: &Pubkey,
) -> Vec<AccountMeta> {
    accounts
        .iter()
        .map(|acc| {
            let is_signer = acc.is_signer || *acc.key == *custody_pda;
            if acc.is_writable {
                AccountMeta::new(*acc.key, is_signer)
            } else {
                AccountMeta::new_readonly(*acc.key, is_signer)
            }
        })
        .collect()
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    let ix = VidaInstruction::try_from_slice(instruction_data)
        .map_err(|_| ProgramError::from(VidaError::InvalidInstructionData))?;

    match ix {
        VidaInstruction::InitializeAccount {
            keeper,
            delegation_expires_at,
            max_notional_quote_atomic,
            max_slippage_bps,
            allowed_usdc_mint,
            allowed_wsol_mint,
            allowed_perp_collateral_mint,
            allowed_perp_canonical_mint,
            allowed_perp_market,
            custody_trader_account,
        } => {
            let mut iter = accounts.iter();
            let payer = next_account_info(&mut iter)?;
            let owner = next_account_info(&mut iter)?;
            let config_info = next_account_info(&mut iter)?;
            let custody_info = next_account_info(&mut iter)?;
            let system_prog = next_account_info(&mut iter)?;

            if !payer.is_signer || !owner.is_signer {
                return Err(VidaError::UnauthorizedActor.into());
            }
            if *system_prog.key != system_program::id() {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }
            if max_notional_quote_atomic == 0 || max_slippage_bps > MAX_ALLOWED_SLIPPAGE_BPS {
                return Err(VidaError::InvalidSlippageBound.into());
            }

            let (expected_config, bump) =
                Pubkey::find_program_address(&[b"vida_account", owner.key.as_ref()], program_id);
            let (expected_custody, custody_bump) =
                Pubkey::find_program_address(&[b"vida_custody", owner.key.as_ref()], program_id);
            if expected_config != *config_info.key || expected_custody != *custody_info.key {
                return Err(VidaError::InvalidSeeds.into());
            }
            if !config_info.data_is_empty() {
                return Err(VidaError::AlreadyInitialized.into());
            }

            let rent = Rent::get()?;
            let lamports = rent.minimum_balance(AccountConfig::LEN);
            let create_ix = system_instruction::create_account(
                payer.key,
                config_info.key,
                lamports,
                AccountConfig::LEN as u64,
                program_id,
            );
            invoke_signed(
                &create_ix,
                &[payer.clone(), config_info.clone(), system_prog.clone()],
                &[&[b"vida_account", owner.key.as_ref(), &[bump]]],
            )?;

            let config = AccountConfig {
                discriminator: ACCOUNT_DISCRIMINATOR,
                owner: *owner.key,
                custody_pda: *custody_info.key,
                custody_bump,
                bump,
                keeper,
                delegation_expires_at,
                paused: false,
                policy_version: 1,
                account_revision: 1,
                max_notional_quote_atomic,
                max_slippage_bps,
                next_auth_nonce: 1,
                allowed_usdc_mint,
                allowed_wsol_mint,
                allowed_perp_collateral_mint,
                allowed_perp_canonical_mint,
                allowed_perp_market,
                custody_trader_account,
                owner_deposited_usdc: 0,
                owner_deposited_fake_usdc: 0,
                keeper_deployed_spot_usdc: 0,
                keeper_deployed_perp_collateral: 0,
                keeper_open_short_quote_notional: 0,
            };
            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_ACCOUNT_INITIALIZED owner={}", owner.key);
            Ok(())
        }

        VidaInstruction::UpdatePolicy {
            new_max_notional_quote_atomic,
            new_max_slippage_bps,
        } => {
            let mut iter = accounts.iter();
            let owner = next_account_info(&mut iter)?;
            let config_info = next_account_info(&mut iter)?;

            let mut config = load_verified_config(program_id, config_info)?;
            verify_owner_only(&config, owner)?;
            if new_max_notional_quote_atomic == 0
                || new_max_slippage_bps > MAX_ALLOWED_SLIPPAGE_BPS
            {
                return Err(VidaError::InvalidSlippageBound.into());
            }
            config.max_notional_quote_atomic = new_max_notional_quote_atomic;
            config.max_slippage_bps = new_max_slippage_bps;
            config.policy_version = config
                .policy_version
                .checked_add(1)
                .ok_or(VidaError::ArithmeticOverflow)?;
            config.account_revision = config
                .account_revision
                .checked_add(1)
                .ok_or(VidaError::ArithmeticOverflow)?;
            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_POLICY_UPDATED policy_version={}", config.policy_version);
            Ok(())
        }

        VidaInstruction::SetKeeper {
            new_keeper,
            new_expires_at,
        } => {
            let mut iter = accounts.iter();
            let owner = next_account_info(&mut iter)?;
            let config_info = next_account_info(&mut iter)?;

            let mut config = load_verified_config(program_id, config_info)?;
            verify_owner_only(&config, owner)?;
            config.keeper = new_keeper;
            config.delegation_expires_at = new_expires_at;
            config.account_revision = config
                .account_revision
                .checked_add(1)
                .ok_or(VidaError::ArithmeticOverflow)?;
            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_KEEPER_UPDATED keeper={}", new_keeper);
            Ok(())
        }

        VidaInstruction::SetPaused { paused } => {
            let mut iter = accounts.iter();
            let owner = next_account_info(&mut iter)?;
            let config_info = next_account_info(&mut iter)?;

            let mut config = load_verified_config(program_id, config_info)?;
            verify_owner_only(&config, owner)?;
            config.paused = paused;
            config.account_revision = config
                .account_revision
                .checked_add(1)
                .ok_or(VidaError::ArithmeticOverflow)?;
            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_PAUSED paused={}", paused);
            Ok(())
        }

        VidaInstruction::OwnerDepositSpl { amount } => {
            if amount == 0 {
                return Err(VidaError::AmountLimitExceeded.into());
            }
            let mut iter = accounts.iter();
            let owner = next_account_info(&mut iter)?;
            let config_info = next_account_info(&mut iter)?;
            let custody_info = next_account_info(&mut iter)?;
            let owner_src_ata = next_account_info(&mut iter)?;
            let custody_dst_ata = next_account_info(&mut iter)?;
            let token_prog = next_account_info(&mut iter)?;

            let mut config = load_verified_config(program_id, config_info)?;
            verify_owner_only(&config, owner)?;
            if *custody_info.key != config.custody_pda {
                return Err(VidaError::InvalidSeeds.into());
            }
            if *token_prog.key != SPL_TOKEN_PROGRAM_ID {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }

            let (src_mint, src_owner, _) = parse_spl_token_account(owner_src_ata)?;
            let (dst_mint, dst_owner, _) = parse_spl_token_account(custody_dst_ata)?;
            if dst_owner != config.custody_pda || src_owner != config.owner {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            if src_mint != dst_mint
                || (src_mint != config.allowed_usdc_mint
                    && src_mint != config.allowed_wsol_mint
                    && src_mint != config.allowed_perp_collateral_mint)
            {
                return Err(VidaError::InvalidAssetMint.into());
            }

            let mut transfer_data = Vec::with_capacity(9);
            transfer_data.push(3u8);
            transfer_data.extend_from_slice(&amount.to_le_bytes());
            let ix = Instruction {
                program_id: SPL_TOKEN_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(*owner_src_ata.key, false),
                    AccountMeta::new(*custody_dst_ata.key, false),
                    AccountMeta::new_readonly(*owner.key, true),
                ],
                data: transfer_data,
            };
            invoke(
                &ix,
                &[
                    owner_src_ata.clone(),
                    custody_dst_ata.clone(),
                    owner.clone(),
                    token_prog.clone(),
                ],
            )?;

            if src_mint == config.allowed_usdc_mint {
                config.owner_deposited_usdc = config
                    .owner_deposited_usdc
                    .checked_add(amount)
                    .ok_or(VidaError::ArithmeticOverflow)?;
            } else if src_mint == config.allowed_perp_collateral_mint {
                config.owner_deposited_fake_usdc = config
                    .owner_deposited_fake_usdc
                    .checked_add(amount)
                    .ok_or(VidaError::ArithmeticOverflow)?;
            }
            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_OWNER_DEPOSIT_SPL amount={}", amount);
            Ok(())
        }

        VidaInstruction::OwnerWithdrawSpl { amount } => {
            if amount == 0 {
                return Err(VidaError::AmountLimitExceeded.into());
            }
            let mut iter = accounts.iter();
            let owner = next_account_info(&mut iter)?;
            let config_info = next_account_info(&mut iter)?;
            let custody_info = next_account_info(&mut iter)?;
            let custody_src_ata = next_account_info(&mut iter)?;
            let owner_dst_ata = next_account_info(&mut iter)?;
            let token_prog = next_account_info(&mut iter)?;

            let config = load_verified_config(program_id, config_info)?;
            verify_owner_only(&config, owner)?;
            if *custody_info.key != config.custody_pda {
                return Err(VidaError::InvalidSeeds.into());
            }
            if *token_prog.key != SPL_TOKEN_PROGRAM_ID {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }

            let (src_mint, src_owner, _) = parse_spl_token_account(custody_src_ata)?;
            let (dst_mint, dst_owner, _) = parse_spl_token_account(owner_dst_ata)?;
            if src_owner != config.custody_pda {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            if dst_owner != config.owner {
                return Err(VidaError::InvalidPayoutDestination.into());
            }
            if src_mint != dst_mint
                || (src_mint != config.allowed_usdc_mint
                    && src_mint != config.allowed_wsol_mint
                    && src_mint != config.allowed_perp_collateral_mint
                    && src_mint != config.allowed_perp_canonical_mint)
            {
                return Err(VidaError::InvalidAssetMint.into());
            }

            let mut transfer_data = Vec::with_capacity(9);
            transfer_data.push(3u8);
            transfer_data.extend_from_slice(&amount.to_le_bytes());
            let ix = Instruction {
                program_id: SPL_TOKEN_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(*custody_src_ata.key, false),
                    AccountMeta::new(*owner_dst_ata.key, false),
                    AccountMeta::new_readonly(config.custody_pda, true),
                ],
                data: transfer_data,
            };
            invoke_signed(
                &ix,
                &[
                    custody_src_ata.clone(),
                    owner_dst_ata.clone(),
                    custody_info.clone(),
                    token_prog.clone(),
                ],
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;
            msg!("VIDA_OWNER_WITHDRAW_SPL amount={}", amount);
            Ok(())
        }

        // Fixed header accounts:
        // [0] actor (signer)
        // [1] account_config (writable)
        // [2] custody_pda (readonly)
        // [3] ember_program (readonly)
        // [4] phoenix_program (readonly)
        // [5] custody_fake_usdc_ata (writable)
        // [6] custody_canonical_ata (writable)
        // [7] trader_account (writable)
        // [8..16] Ember deposit accounts (8)
        // [16..] Phoenix deposit_funds accounts
        VidaInstruction::ExecutePhoenixDeposit {
            amount,
            auth_nonce,
            policy_version,
            account_revision,
        } => {
            if accounts.len() < 17 {
                return Err(VidaError::InvalidInstructionData.into());
            }
            let actor = &accounts[0];
            let config_info = &accounts[1];
            let custody_info = &accounts[2];
            let ember_prog = &accounts[3];
            let phoenix_prog = &accounts[4];
            let cust_fake_ata = &accounts[5];
            let cust_canon_ata = &accounts[6];
            let trader_account = &accounts[7];
            let ember_accounts = &accounts[8..16];
            let phoenix_accounts = &accounts[16..];

            let mut config = load_verified_config(program_id, config_info)?;
            let now = Clock::get()?.unix_timestamp;
            verify_venue_actor(
                &mut config,
                actor,
                now,
                policy_version,
                account_revision,
                auth_nonce,
            )?;
            let is_owner = *actor.key == config.owner;
            if amount == 0 || amount > config.max_notional_quote_atomic {
                return Err(VidaError::AmountLimitExceeded.into());
            }
            if !is_owner {
                config.keeper_deployed_perp_collateral = config
                    .keeper_deployed_perp_collateral
                    .checked_add(amount)
                    .ok_or(VidaError::ArithmeticOverflow)?;
                if config.keeper_deployed_perp_collateral > config.max_notional_quote_atomic {
                    return Err(VidaError::AmountLimitExceeded.into());
                }
            }
            if *custody_info.key != config.custody_pda {
                return Err(VidaError::InvalidSeeds.into());
            }
            if *ember_prog.key != EMBER_PROGRAM_ID
                || *phoenix_prog.key != PHOENIX_ETERNAL_PROGRAM_ID
            {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }
            if *trader_account.key != config.custody_trader_account {
                return Err(VidaError::InvalidVenueMarketOrTrader.into());
            }

            let (f_mint, f_owner, _) = parse_spl_token_account(cust_fake_ata)?;
            let (c_mint, c_owner, _) = parse_spl_token_account(cust_canon_ata)?;
            if f_owner != config.custody_pda || c_owner != config.custody_pda {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            if f_mint != config.allowed_perp_collateral_mint
                || c_mint != config.allowed_perp_canonical_mint
            {
                return Err(VidaError::InvalidAssetMint.into());
            }
            if *ember_accounts[0].key != config.custody_pda
                || *ember_accounts[2].key != config.allowed_perp_collateral_mint
                || *ember_accounts[3].key != config.allowed_perp_canonical_mint
                || *ember_accounts[4].key != *cust_fake_ata.key
                || *ember_accounts[5].key != *cust_canon_ata.key
                || *ember_accounts[7].key != SPL_TOKEN_PROGRAM_ID
            {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            if phoenix_accounts.len() < 8
                || *phoenix_accounts[0].key != PHOENIX_ETERNAL_PROGRAM_ID
                || *phoenix_accounts[3].key != config.custody_pda
                || *phoenix_accounts[4].key != *cust_canon_ata.key
                || *phoenix_accounts[5].key != config.custody_trader_account
                || *phoenix_accounts[7].key != SPL_TOKEN_PROGRAM_ID
            {
                return Err(VidaError::InvalidVenueMarketOrTrader.into());
            }

            let mut ember_data = Vec::with_capacity(16);
            ember_data.extend_from_slice(&EMBER_DISC_DEPOSIT);
            ember_data.extend_from_slice(&amount.to_le_bytes());
            let ember_ix = Instruction {
                program_id: EMBER_PROGRAM_ID,
                accounts: forward_account_metas(ember_accounts, &config.custody_pda),
                data: ember_data,
            };
            invoke_signed(
                &ember_ix,
                ember_accounts,
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            let mut phx_data = Vec::with_capacity(16);
            phx_data.extend_from_slice(&PHOENIX_DISC_DEPOSIT_FUNDS);
            phx_data.extend_from_slice(&amount.to_le_bytes());
            let phx_ix = Instruction {
                program_id: PHOENIX_ETERNAL_PROGRAM_ID,
                accounts: forward_account_metas(phoenix_accounts, &config.custody_pda),
                data: phx_data,
            };
            invoke_signed(
                &phx_ix,
                phoenix_accounts,
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_PHOENIX_DEPOSIT_CPI amount={}", amount);
            Ok(())
        }

        // Fixed header accounts:
        // [0] actor (signer)
        // [1] account_config (writable)
        // [2] custody_pda (readonly)
        // [3] phoenix_program (readonly)
        // [4] trader_account (writable)
        // [5] orderbook (writable)
        // [6..] Phoenix place_market_order accounts
        VidaInstruction::ExecutePhoenixOrder {
            side,
            num_base_lots,
            price_in_ticks,
            reduce_only,
            expected_ref_ticks,
            requested_slippage_bps,
            auth_nonce,
            policy_version,
            account_revision,
        } => {
            if accounts.len() < 15 {
                return Err(VidaError::InvalidInstructionData.into());
            }
            let actor = &accounts[0];
            let config_info = &accounts[1];
            let custody_info = &accounts[2];
            let phoenix_prog = &accounts[3];
            let trader_account = &accounts[4];
            let orderbook = &accounts[5];
            let phoenix_accounts = &accounts[6..];

            let mut config = load_verified_config(program_id, config_info)?;
            let now = Clock::get()?.unix_timestamp;
            verify_venue_actor(
                &mut config,
                actor,
                now,
                policy_version,
                account_revision,
                auth_nonce,
            )?;
            let is_owner = *actor.key == config.owner;
            if *custody_info.key != config.custody_pda {
                return Err(VidaError::InvalidSeeds.into());
            }
            if *phoenix_prog.key != PHOENIX_ETERNAL_PROGRAM_ID {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }
            if *trader_account.key != config.custody_trader_account
                || *orderbook.key != config.allowed_perp_market
            {
                return Err(VidaError::InvalidVenueMarketOrTrader.into());
            }
            if phoenix_accounts.len() < 9
                || *phoenix_accounts[0].key != PHOENIX_ETERNAL_PROGRAM_ID
                || *phoenix_accounts[3].key != config.custody_pda
                || *phoenix_accounts[4].key != config.custody_trader_account
                || *phoenix_accounts[phoenix_accounts.len() - 2].key != config.allowed_perp_market
            {
                return Err(VidaError::InvalidVenueMarketOrTrader.into());
            }
            // Keeper is strictly restricted to basis-carry actions: open SHORT (1, false) or close LONG (0, true)
            if !is_owner && !((side == 1 && !reduce_only) || (side == 0 && reduce_only)) {
                return Err(VidaError::UnauthorizedActor.into());
            }

            // Use trusted on-chain mark price from Phoenix PerpAssetMap (phoenix_accounts[5]), not caller input alone
            let onchain_mark_ticks =
                read_trusted_perp_mark_ticks(&phoenix_accounts[5], &config.allowed_perp_market)?;
            let ref_ticks = if is_owner {
                expected_ref_ticks
            } else {
                onchain_mark_ticks
            };
            validate_perp_order_bounds(
                &config,
                side,
                num_base_lots,
                price_in_ticks,
                ref_ticks,
                requested_slippage_bps,
            )?;
            if !is_owner {
                let order_quote_notional = u64::try_from(
                    (num_base_lots as u128)
                        .checked_mul(price_in_ticks as u128)
                        .and_then(|v| v.checked_mul(10))
                        .ok_or(VidaError::ArithmeticOverflow)?,
                )
                .map_err(|_| ProgramError::from(VidaError::ArithmeticOverflow))?;
                if side == 1 && !reduce_only {
                    config.keeper_open_short_quote_notional = config
                        .keeper_open_short_quote_notional
                        .checked_add(order_quote_notional)
                        .ok_or(VidaError::ArithmeticOverflow)?;
                    if config.keeper_open_short_quote_notional > config.max_notional_quote_atomic {
                        return Err(VidaError::AmountLimitExceeded.into());
                    }
                } else if side == 0 && reduce_only {
                    config.keeper_open_short_quote_notional = config
                        .keeper_open_short_quote_notional
                        .saturating_sub(order_quote_notional);
                }
            }

            let order_data = encode_phoenix_ioc_market_order(
                side,
                num_base_lots,
                price_in_ticks,
                reduce_only,
            );
            let ix = Instruction {
                program_id: PHOENIX_ETERNAL_PROGRAM_ID,
                accounts: forward_account_metas(phoenix_accounts, &config.custody_pda),
                data: order_data,
            };
            invoke_signed(
                &ix,
                phoenix_accounts,
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_PHOENIX_ORDER_CPI side={} lots={}", side, num_base_lots);
            Ok(())
        }

        // Fixed header accounts:
        // [0] actor (signer)
        // [1] account_config (writable)
        // [2] custody_pda (readonly)
        // [3] ember_program (readonly)
        // [4] phoenix_program (readonly)
        // [5] custody_fake_usdc_ata (writable)
        // [6] custody_canonical_ata (writable)
        // [7] trader_account (writable)
        // [8] ember_acct_count? -> fixed 8 Ember accounts at [len - 8..], Phoenix withdraw_funds at [8..len - 8]
        VidaInstruction::ExecutePhoenixWithdrawToCustody {
            amount,
            auth_nonce,
            policy_version,
            account_revision,
        } => {
            if amount == 0 || accounts.len() < 24 {
                return Err(VidaError::InvalidInstructionData.into());
            }
            let actor = &accounts[0];
            let config_info = &accounts[1];
            let custody_info = &accounts[2];
            let ember_prog = &accounts[3];
            let phoenix_prog = &accounts[4];
            let cust_fake_ata = &accounts[5];
            let cust_canon_ata = &accounts[6];
            let trader_account = &accounts[7];
            let ember_start = accounts.len() - 8;
            let phoenix_accounts = &accounts[8..ember_start];
            let ember_accounts = &accounts[ember_start..];

            let mut config = load_verified_config(program_id, config_info)?;
            let now = Clock::get()?.unix_timestamp;
            verify_venue_actor(
                &mut config,
                actor,
                now,
                policy_version,
                account_revision,
                auth_nonce,
            )?;
            if *custody_info.key != config.custody_pda {
                return Err(VidaError::InvalidSeeds.into());
            }
            if *ember_prog.key != EMBER_PROGRAM_ID
                || *phoenix_prog.key != PHOENIX_ETERNAL_PROGRAM_ID
            {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }
            if *trader_account.key != config.custody_trader_account {
                return Err(VidaError::InvalidVenueMarketOrTrader.into());
            }

            let (f_mint, f_owner, _) = parse_spl_token_account(cust_fake_ata)?;
            let (c_mint, c_owner, _) = parse_spl_token_account(cust_canon_ata)?;
            if f_owner != config.custody_pda || c_owner != config.custody_pda {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            if f_mint != config.allowed_perp_collateral_mint
                || c_mint != config.allowed_perp_canonical_mint
            {
                return Err(VidaError::InvalidAssetMint.into());
            }
            if phoenix_accounts.len() < 9
                || *phoenix_accounts[0].key != PHOENIX_ETERNAL_PROGRAM_ID
                || *phoenix_accounts[3].key != config.custody_pda
                || *phoenix_accounts[4].key != config.custody_trader_account
                || *phoenix_accounts[5].owner != PHOENIX_ETERNAL_PROGRAM_ID
                || *phoenix_accounts[7].key != *cust_canon_ata.key
                || *phoenix_accounts[8].key != SPL_TOKEN_PROGRAM_ID
            {
                return Err(VidaError::InvalidVenueMarketOrTrader.into());
            }
            if *ember_accounts[0].key != config.custody_pda
                || *ember_accounts[2].key != config.allowed_perp_collateral_mint
                || *ember_accounts[3].key != config.allowed_perp_canonical_mint
                || *ember_accounts[4].key != *cust_fake_ata.key
                || *ember_accounts[5].key != *cust_canon_ata.key
                || *ember_accounts[7].key != SPL_TOKEN_PROGRAM_ID
            {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            config.keeper_deployed_perp_collateral = config
                .keeper_deployed_perp_collateral
                .saturating_sub(amount);

            let mut phx_data = Vec::with_capacity(16);
            phx_data.extend_from_slice(&PHOENIX_DISC_WITHDRAW_FUNDS);
            phx_data.extend_from_slice(&amount.to_le_bytes());
            let phx_ix = Instruction {
                program_id: PHOENIX_ETERNAL_PROGRAM_ID,
                accounts: forward_account_metas(phoenix_accounts, &config.custody_pda),
                data: phx_data,
            };
            invoke_signed(
                &phx_ix,
                phoenix_accounts,
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            // Match Rise SDK's buildWithdrawIxsResolved sequence: approve Ember state to burn canonical collateral.
            let mut approve_data = Vec::with_capacity(9);
            approve_data.push(4u8); // SPL Token Approve
            approve_data.extend_from_slice(&amount.to_le_bytes());
            let approve_ix = Instruction {
                program_id: SPL_TOKEN_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(*cust_canon_ata.key, false),
                    AccountMeta::new_readonly(*ember_accounts[1].key, false),
                    AccountMeta::new_readonly(config.custody_pda, true),
                ],
                data: approve_data,
            };
            invoke_signed(
                &approve_ix,
                &[
                    cust_canon_ata.clone(),
                    ember_accounts[1].clone(),
                    custody_info.clone(),
                    ember_accounts[7].clone(),
                ],
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            let mut ember_data = Vec::with_capacity(17);
            ember_data.extend_from_slice(&EMBER_DISC_WITHDRAW);
            ember_data.push(1u8); // Option::Some
            ember_data.extend_from_slice(&amount.to_le_bytes());
            let ember_ix = Instruction {
                program_id: EMBER_PROGRAM_ID,
                accounts: forward_account_metas(ember_accounts, &config.custody_pda),
                data: ember_data,
            };
            invoke_signed(
                &ember_ix,
                ember_accounts,
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!("VIDA_PHOENIX_WITHDRAW_TO_CUSTODY amount={}", amount);
            Ok(())
        }

        // Fixed header accounts:
        // [0] actor (signer)
        // [1] account_config (writable)
        // [2] custody_pda (readonly)
        // [3] target_program (readonly) -> MUST equal JUPITER_V6_PROGRAM_ID
        // [4] custody_source_ata (writable)
        // [5] custody_dest_ata (writable)
        // [6] perp_asset_map (readonly) -> Phoenix PerpAssetMap for trusted on-chain mark reference
        // [7..] Jupiter swap instruction accounts
        VidaInstruction::ExecuteJupiterSwap {
            input_amount,
            min_out_amount,
            expected_input_mint,
            expected_output_mint,
            auth_nonce,
            policy_version,
            account_revision,
            swap_ix_data,
        } => {
            if accounts.len() < 8 || input_amount == 0 || min_out_amount == 0 {
                return Err(VidaError::InvalidInstructionData.into());
            }
            let actor = &accounts[0];
            let config_info = &accounts[1];
            let custody_info = &accounts[2];
            let target_prog = &accounts[3];
            let cust_src_ata = &accounts[4];
            let cust_dst_ata = &accounts[5];
            let perp_asset_map_info = &accounts[6];
            let swap_accounts = &accounts[7..];

            let mut config = load_verified_config(program_id, config_info)?;
            let now = Clock::get()?.unix_timestamp;
            verify_venue_actor(
                &mut config,
                actor,
                now,
                policy_version,
                account_revision,
                auth_nonce,
            )?;
            let is_owner = *actor.key == config.owner;
            if *custody_info.key != config.custody_pda {
                return Err(VidaError::InvalidSeeds.into());
            }
            if *target_prog.key != JUPITER_V6_PROGRAM_ID {
                return Err(VidaError::UnauthorizedCpiTarget.into());
            }

            let is_usdc_to_wsol = expected_input_mint == config.allowed_usdc_mint
                && expected_output_mint == config.allowed_wsol_mint;
            let is_wsol_to_usdc = expected_input_mint == config.allowed_wsol_mint
                && expected_output_mint == config.allowed_usdc_mint;
            if !is_usdc_to_wsol && !is_wsol_to_usdc {
                return Err(VidaError::InvalidAssetMint.into());
            }

            let mark_ticks = read_trusted_perp_mark_ticks(
                perp_asset_map_info,
                &config.allowed_perp_market,
            )?;
            let policy_min_out = compute_owner_policy_swap_min_out(
                input_amount,
                mark_ticks,
                config.max_slippage_bps,
                is_usdc_to_wsol,
            )?;
            if !is_owner && min_out_amount < policy_min_out {
                return Err(VidaError::MinOutputViolation.into());
            }

            if is_usdc_to_wsol {
                if input_amount > config.max_notional_quote_atomic {
                    return Err(VidaError::AmountLimitExceeded.into());
                }
                if !is_owner {
                    config.keeper_deployed_spot_usdc = config
                        .keeper_deployed_spot_usdc
                        .checked_add(input_amount)
                        .ok_or(VidaError::ArithmeticOverflow)?;
                    if config.keeper_deployed_spot_usdc > config.max_notional_quote_atomic {
                        return Err(VidaError::AmountLimitExceeded.into());
                    }
                }
            } else {
                let approx_usdc_in = (input_amount as u128)
                    .checked_mul(mark_ticks as u128)
                    .ok_or(VidaError::ArithmeticOverflow)?
                    / 1_000_000u128;
                if approx_usdc_in > config.max_notional_quote_atomic as u128 {
                    return Err(VidaError::AmountLimitExceeded.into());
                }
            }

            if !swap_accounts.iter().any(|a| *a.key == *cust_src_ata.key)
                || !swap_accounts.iter().any(|a| *a.key == *cust_dst_ata.key)
            {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }

            let (src_mint, src_owner, pre_in) = parse_spl_token_account(cust_src_ata)?;
            let (dst_mint, dst_owner, pre_out) = parse_spl_token_account(cust_dst_ata)?;
            if src_owner != config.custody_pda || dst_owner != config.custody_pda {
                return Err(VidaError::InvalidTokenAccountOwner.into());
            }
            if src_mint != expected_input_mint || dst_mint != expected_output_mint {
                return Err(VidaError::InvalidAssetMint.into());
            }

            let ix = Instruction {
                program_id: JUPITER_V6_PROGRAM_ID,
                accounts: forward_account_metas(swap_accounts, &config.custody_pda),
                data: swap_ix_data,
            };
            invoke_signed(
                &ix,
                swap_accounts,
                &[&[
                    b"vida_custody",
                    config.owner.as_ref(),
                    &[config.custody_bump],
                ]],
            )?;

            let (_, _, post_in) = parse_spl_token_account(cust_src_ata)?;
            let (_, _, post_out) = parse_spl_token_account(cust_dst_ata)?;
            let spent = pre_in
                .checked_sub(post_in)
                .ok_or(VidaError::AmountLimitExceeded)?;
            let received = post_out
                .checked_sub(pre_out)
                .ok_or(VidaError::MinOutputViolation)?;
            if spent == 0 || spent > input_amount {
                return Err(VidaError::AmountLimitExceeded.into());
            }
            if received < min_out_amount || (!is_owner && received < policy_min_out) {
                return Err(VidaError::MinOutputViolation.into());
            }
            if !is_owner && is_wsol_to_usdc {
                config.keeper_deployed_spot_usdc =
                    config.keeper_deployed_spot_usdc.saturating_sub(received);
            }

            let mut dst = config_info.try_borrow_mut_data()?;
            config.pack_into(&mut dst)?;
            msg!(
                "VIDA_JUPITER_SWAP_CPI spent={} received={}",
                spent,
                received
            );
            Ok(())
        }
    }
}
