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
| Phoenix withdrawal 150-slot cooldown | **Venue-enforced** (Phoenix program enforces cooldown on `WithdrawFunds`) | **Venue-enforced** (unchanged; Surfpool + devnet tested) |
| External withdrawal destination = owner | **On-chain** (user wallet directly signs `WithdrawFunds` / SPL transfer) | **On-chain** (VIDA program enforces `owner` signer + `destination.owner == owner`; keeper blocked) |
| Trade delegation scope, expiry, pause & revocation | **Service-only** (`StrategyApplicationService` + SQLite `authoritative_accounts`; NO on-chain keeper yet) | **On-chain** (VIDA Anchor `AccountConfig` PDA rejects expired/revoked/paused keeper CPIs) |
| Max notional & slippage policy limits | **Service-only** (`evaluateStrategyDecision` + `authorizeOperation` + SQLite policy) | **On-chain + Service** (program stores and checks hard policy limits on CPI invocation) |
| Exactly-once leg lock, `leg_attempts` & crash-safe settlement | **Service-only** (in-process `withAccountLock` + SQLite WAL/savepoints + unique economic ledger key) | **On-chain + Service** (program account state / nonce prevents replay; SQLite stays off-chain index) |
| Single-strategy per trader collateral isolation | **Service-only** (`ACTIVE_STRATEGY_ISOLATION_REQUIRED` + `externalCollateralNetDeltaAtomic`) | **On-chain** (isolated per-strategy PDA / Trader sub-account or on-chain collateral ledger) |
| Margin schedule & liquidation policy | **Incomplete (`UNKNOWN`)** (local Phoenix fixture omits explicit maintenance margin schedule) | **Venue / Program-verified** (explicit venue margin schedule + on-chain health check) |

---

## 5. Exact First P4 Task & Prerequisites

### Prerequisites (Currently Blocked / Unqualified — see `docs/CAPABILITY_MATRIX.md`)
1. **Rust / Solana CLI / Anchor Toolchain Qualification**: Verify installed toolchain versions in WSL (`rustc`, `cargo`, `solana`, `anchor`, BPF/SBF build tools) and qualify deterministic compilation + `cargo test` / Anchor test execution.
2. **Local Surfpool Program Deploy & Adversarial Test Gate**: Deploy the initial VIDA Managed Custody & Keeper Delegation Anchor program onto local Surfpool (`127.0.0.1:8899`) and pass adverse on-chain tests (cross-account theft attempt, keeper external withdrawal attempt, expired/revoked delegate rejection, paused owner override, parameter bound overflow).
3. **Deployed Devnet / Deployed Program Gates (P0/P2)**: Re-attempt deployed devnet deployment & program verification once toolchain and network access are authorized (requires explicit user confirmation before any non-local spend or deployed mutation).

### Exact First P4 Task
**P4.1 — Toolchain Qualification & Minimal VIDA Managed Custody / Trade-Only Delegate Program (Local Surfpool First)**:
1. Check `rustup`, `solana-cli`, and `anchor-cli` availability and pin exact versions in `docs/CAPABILITY_MATRIX.md` (do NOT modify locked TypeScript dependencies).
2. Design and test a minimal Anchor program (`programs/vida_vault` or equivalent) implementing ONLY:
   - Per-owner custody PDA (`AccountConfig` + owned token/collateral vaults; zero pooled funds),
   - Owner-signed deposit, owner-signed external withdrawal (strictly to owner ATA), owner-signed pause/delegate-revocation,
   - Scoped `keeper_delegate` authorization with expiry, revision, max notional, max slippage, and **no external withdrawal instruction path**.
3. Prove on-chain rejection on adverse inputs against local Surfpool before wiring any keeper loop or P4 UI toggle.
