# VIDA P4 Managed Custody & Delegated Keeper Handoff

## 1. Scope Boundary: Frozen Local P3 Trade vs P4 Managed

**Local P3 Trade (Frozen Foundation)** executes exclusively in single-user non-custodial Trade mode against a local Surfpool mainnet-fork (`http://127.0.0.1:8899`):
- The user's own Wallet Standard keypair (`ownerId === accountId`) directly signs every transaction (`deposit`, `spot`, `perp`, `recovery_spot`, `withdraw`).
- There is no delegated keeper, no on-chain VIDA Vault/Policy PDA, no off-host server signing keypair, and no deployed devnet/mainnet program.
- All execution-integrity controls implemented in P3 (per-account mutex, immutable `leg_attempts`, atomic SQLite settlement, live Phoenix tick price bounds, single-strategy Trader isolation, external-change reconciliation pause, and `/api/state` session cookie checks) are **local Trade guarantees**, NOT on-chain Managed custody proofs.

**P4 Managed Mode** introduces autonomous keeper-assisted entry/exit/rebalance while keeping non-pooled individual ownership and owner-only withdrawal guarantees enforced by deployed Solana/Anchor program accounts rather than only application/SQLite checks.

---

## 2. Minimum Proofs Required for Individual Managed Custody

Before any Managed-mode operation (`productMode: 'MANAGED'`) can be marked capable or enabled:
1. **Distinct Per-User Custody PDA (`AccountRoot` / `StrategyVault`)**:
   - Deterministic PDA derived per owner pubkey (e.g., `["vida_account", owner_pubkey]`); zero shared/pooled multi-user vaults or commingled share tokens (no ERC-4626/SPL share mints).
   - Program test proving owner A cannot deposit to, withdraw from, modify policy on, or close owner B's PDA (cross-account signer & seed mismatch rejected on-chain).
2. **Owner-Only External Withdrawal Authority**:
   - External withdrawal instructions MUST require the owner's direct signature (not the delegated keeper's signature) AND verify destination token/collateral ATA authority equals `owner`.
   - Program test proving delegated keeper attempting an external withdrawal instruction or substituting a non-owner destination fails on-chain with custom program error.
3. **Owner Pause / Delegation Revocation Override**:
   - Owner can pause automation or revoke keeper delegation on-chain at any time without keeper cooperation or co-signing, leaving only owner-signed `EXIT_PAIR` and `WITHDRAW` active.
   - Program test verifying immediate rejection of any subsequent keeper-signed instruction after owner pause/revocation on-chain.

---

## 3. Minimum Proofs Required for Delegated Keeper Authority

Before a delegated keeper keypair is authorized to submit automated `ENTER_PAIR`, `EXIT_PAIR`, or collateral-rebalance instructions:
1. **Strict Separation of Trade Authority vs Withdrawal Authority**:
   - Separate program-enforced roles: `keeper_delegate` can invoke strategy entry/exit/rebalance CPIs strictly bounded within owner-controlled PDAs and approved venue accounts, and has zero instruction path to move assets out of owner custody.
2. **On-Chain Delegate Expiry, Scope & Revision Binding**:
   - On-chain state stores `delegate_pubkey`, `delegate_expires_at_ts`, `account_revision`, `policy_version`, `max_notional_quote_atomic`, `max_slippage_bps`, and `paused`.
   - Keeper instructions referencing expired `delegate_expires_at_ts`, revoked delegate pubkey, stale `account_revision`, or `paused == true` MUST fail in the Solana program itself.
3. **On-Chain Parameter & Venue CPI Constraints**:
   - Keeper CPI target accounts (Jupiter swap program / route mints, Phoenix Eternal perp program / SOL market / trader PDA) and conservative slippage/price bounds MUST be checked on-chain rather than only validated by TypeScript API routes.

---

## 4. Enforcement Truth Table (P3 Current State vs Required P4 State)

Controls MUST never be mislabeled as on-chain if they execute only in Node.js/SQLite or on the venue program:

| Control | Current P3 Local Trade Enforcement | Required P4 Managed Enforcement |
| --- | --- | --- |
| Asset ownership & tx signature validity | **On-chain / Venue** (Solana runtime + SPL Token + Phoenix Trader `owner` signer) | **On-chain** (`VIDA` Anchor program `owner` / `delegate` PDA checks) |
| Perp order price bound & reduce-only flag | **Venue-enforced** (Phoenix `PlaceOrder` `priceInTicks`, `OrderFlags::ReduceOnly`) + **Service-computed** (`computeConservativePerpPriceBound`) | **On-chain + Venue** (program verifies limit tick / slippage / reduce-only bounds before CPI) |
| Phoenix withdrawal 150-slot cooldown | **Venue-enforced** (Phoenix program enforces cooldown on `WithdrawFunds`) | **Venue-enforced** (unchanged; verified on local Surfpool; public Devnet **BLOCKED**) |
| External withdrawal destination = owner | **On-chain** (user wallet directly signs `WithdrawFunds` / SPL transfer) | **On-chain** (VIDA program enforces `owner` signer + `destination.owner == owner`; keeper blocked) |
| Trade delegation scope, expiry, pause & revocation | **Service-only** (`StrategyApplicationService` + SQLite `authoritative_accounts`; NO on-chain keeper yet) | **On-chain** (VIDA Anchor `AccountConfig` PDA rejects expired/revoked/paused keeper CPIs) |
| Max notional & slippage policy limits | **Service-only** (`evaluateStrategyDecision` + `authorizeOperation` + SQLite policy) | **On-chain + Service** (program stores and checks hard policy limits on CPI invocation) |
| Exactly-once leg lock, `leg_attempts` & crash-safe settlement | **Service-only** (in-process `withAccountLock` + SQLite WAL/savepoints + unique economic ledger key) | **On-chain + Service** (program account state / nonce prevents replay; SQLite stays off-chain index) |
| Single-strategy per trader collateral isolation | **Service-only** (`ACTIVE_STRATEGY_ISOLATION_REQUIRED` + `externalCollateralNetDeltaAtomic`) | **On-chain** (isolated per-strategy PDA / Trader sub-account or on-chain collateral ledger) |
| Margin schedule & liquidation policy | **Incomplete (`UNKNOWN`)** (local Phoenix fixture omits explicit maintenance margin schedule) | **Venue / Program-verified** (explicit venue margin schedule + on-chain health check) |

---

## 5. P4.1 Completion & P4.2 Prerequisites

### P4.1 Completed Locally on Surfpool (`programs/vida_managed`)
1. **Qualified Toolchain (`rust-toolchain.toml`, `Cargo.toml`, `Cargo.lock`):** Pinned `Rust 1.100.1` / `Cargo 1.100.1` alongside `solana-cli 4.4.2` (`cargo-build-sbf 4.5.0`, platform-tools `v1.57`) and `surfpool 1.9.0` in WSL2 Ubuntu `24.04.2 LTS`, using native `solana-program =2.2.1` and `borsh =1.5.7` while leaving locked TypeScript dependencies (`@solana/kit@8.6.0`, `@ellipsis-labs/rise@0.13.0`) unmodified.
2. **Venue Authority & Minimal Non-Pooled Program Proven (`npm run test:p4`, `cargo test -p vida_managed`):**
   - Verified `Custody PDA` SPL ATA ownership, Phoenix `RegisterTrader` PDA authority (`SetTraderCapabilitiesDelegated` remains local fixture-admin-gated), native `DelegateTrader` (`positionAuthority` can place orders while `WithdrawFunds` rejects non-`authority`), and Jupiter V2 `/swap/v2/build` CPI with `wrapAndUnwrapSol=false`.
   - Built and deployed `programs/vida_managed` (`132K` SBF) on Surfpool, proving `InitializeAccount`, `OwnerDepositSpl`, `ExecutePhoenixDeposit`, `ExecuteJupiterSwap`, `ExecutePhoenixOrder` (SHORT & `ReduceOnly`), `SetPaused`, unilateral owner recovery without keeper cooperation, `ExecutePhoenixWithdrawToCustody` + `OwnerWithdrawSpl`, `UpdatePolicy`, `SetKeeper`, and all 11 adverse rejections (`6004`–`6017`).

### Remaining Shared Execution Prerequisites for P4.2 & Deployment
1. **Jupiter Refreshed-Quote `min_out_amount` Binding:** `vida_managed::ExecuteJupiterSwap` enforces explicit on-chain `min_out_amount` via pre/post token ATA delta, so off-chain Trade/Managed planners (`src/adapters/jupiter-spot.ts` / `src/runtime/trade-service.ts`) must derive and pass `minOutAmount` consistently when rebuilding routes after quote refresh rather than relying solely on opaque swap instruction bytes.
2. **External Collateral Event vs Delta Classification:** Out-of-band external collateral deposits currently trigger `PAUSED_RECONCILIATION` and net delta exclusion in P3 Trade (`S2.8`); P4.2 Managed accounting must emit explicit reconciliation economic-event classification before auto-resuming keeper delegation.
3. **Durable Cross-Process Coordination + On-Chain Replay:** Keep `withAccountLock` as a single-process FIFO guard, upgrade P4.2 worker orchestration with persistent SQLite/lease coordination across multiple processes, and bind keeper operations directly to `vida_managed`'s on-chain monotonic `next_auth_nonce`.
4. **Upgrade Authority & Deployed Devnet / Mainnet Gates:** Local Surfpool builds leave `vida_managed` upgradeable via the local deployer keypair and `SetTraderCapabilitiesDelegated` admin-gated by the Phoenix fixture; deployed Devnet/Testnet P0/P2 gates remain **BLOCKED** and require explicit authorization before any external network deployment or funded execution.
