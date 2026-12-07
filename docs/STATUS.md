# VIDA status

**Updated:** 2026-12-07  
**Active Gate:** **P4.1 Local Surfpool Managed Authority & Program Verified** (`3/3` Cargo, `1/1` Surfpool SBF + 11 adverse checks; P3 Trade remains **FROZEN** at `40/40` offline & `8/8` Surfpool; **DEPLOYED P0/P2 REMAIN BLOCKED**; **`C09` REMAINS SIMULATED**)

## P4.1 Completion Summary

- **Toolchain Qualified (`rust-toolchain.toml`, `Cargo.toml`, `Cargo.lock`):** Pinned `rustc 1.100.1` / `cargo 1.100.1`, `solana-cli 4.4.2`, `cargo-build-sbf 4.5.0` (platform-tools `v1.57`), and native `solana-program =2.2.1` + `borsh =1.5.7` in WSL2 Ubuntu `24.04.2 LTS` (`surfpool 1.9.0`), leaving frozen TypeScript dependencies unmodified.
- **Venue Authority Proven on Surfpool:** Verified `Custody PDA` SPL ATA ownership, Phoenix `RegisterTrader` PDA authority (`SetTraderCapabilitiesDelegated` remains local fixture-admin-gated), native `DelegateTrader` (`positionAuthority` places orders while `WithdrawFunds` rejects non-`authority`, without enforcing pause/expiry/policy or Jupiter spot limits), and Jupiter V2 `/swap/v2/build` CPI with `wrapAndUnwrapSol=false`.
- **Minimal Non-Pooled Program & TypeScript Client (`programs/vida_managed/**`, `src/managed/**`):** Implemented per-owner `AccountConfig` (`["vida_account", owner]`, `349` bytes) + `Custody PDA` (`["vida_custody", owner]`), owner-only external withdrawal (`OwnerWithdrawSpl`), owner recovery/pause/revocation/policy updates, CPI allowlists (`EMBER`, `PHOENIX_ETERNAL`, `JUPITER_V6`), perp tick/notional bounds, swap `min_out_amount` verification, and monotonic `next_auth_nonce` replay protection (`132K` SBF).
- **Direct On-Chain Adverse Enforcement (`scripts/p4-managed-program.test.ts`):** Verified positive flow (`InitializeAccount`, `OwnerDepositSpl`, `ExecutePhoenixDeposit`, `ExecuteJupiterSwap`, `ExecutePhoenixOrder` SHORT & `ReduceOnly`, `SetPaused`, unilateral Owner recovery without keeper, `ExecutePhoenixWithdrawToCustody`, `OwnerWithdrawSpl`, `UpdatePolicy`, `SetKeeper`) and all 11 adverse rejections (`6004`–`6017`) on Surfpool.
- **Explicit P4.2 Prerequisites Preserved (`docs/P4_HANDOFF.md`):** Keep off-chain Jupiter refreshed-quote `min_out_amount` binding, explicit external-collateral reconciliation events vs net delta classification, and durable multi-process worker coordination alongside on-chain nonces, plus explicit note of local deployer upgrade authority.

## Verified Commands

- `cargo test -p vida_managed`: **3 passed, 0 failed** (`pack_roundtrip_and_order_bytes`, `perp_price_and_amount_bounds`, `keeper_delegation_guards_and_owner_override`)
- `cargo build-sbf`: **exit 0** (`target/deploy/vida_managed.so`, `132K`)
- `npm run test:p4`: **1 passed, 0 failed, 0 skipped** (`scripts/p4-managed-program.test.ts` live Surfpool SBF)
- `npm run test:surfpool`: **8 passed, 0 failed, 0 skipped** (`S2.1`–`S2.8` live Surfpool)
- `npm run typecheck`: **exit 0**
- `npm test`: **40 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19`, `P2.1`–`P2.12`, `P3.1`–`P3.9`)
- `npm run build`: **exit 0** (`next@15.5.12`)

## Blockers & Next Action

- **Blockers:** Deployed Devnet/Testnet P0/P2 gates remain **BLOCKED**; Phoenix local capability activation requires fixture admin; `C09` extension signing remains **SIMULATED**; P4.2 keeper runtime & UI integration not yet built.
- **Exact Next Action:** Execute **P4.2** — integrate `src/managed/` Custody PDA instruction builders and Jupiter refreshed-quote `min_out_amount` binding into Managed runtime orchestration (`MANUAL`/`SUGGEST`/`DELEGATED`) against Surfpool without altering frozen P3 Trade paths.
