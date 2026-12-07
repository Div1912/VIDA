# VIDA status

**Updated:** 2026-12-07  
**Active Gate:** **P7 Integrated Validation Complete Locally (`SIMULATED_LOCAL` Surfpool + CI)** — Trade (`40` offline, `8/8` Surfpool), Managed (`3/3` Cargo, `A1`–`A15` SBF `test:p4`, `P4.10`–`P5.5`), Hyperliquid Read-Only (`/info` `P6.1`–`P6.5`), and Integrated Desktop/Mobile Chromium E2E (`1/1`); **Public Deploy, Real Funds, Devnet `P0`/`P2`, `C09` Live Extension & HL EVM Writes REMAIN BLOCKED**

## P7 Hardening & Validation Summary

- **On-Chain Managed Flow & Verified Receipts (`src/managed/vida-managed-{runtime,service}.ts`, `app/api/managed/*`, `components/managed-dashboard.tsx`):** Removed fabricated deposit/payout paths; wired `INIT_ACCOUNT`, `OWNER_DEPOSIT_SPL`, `UPDATE_MANDATE`, `SET_PAUSED`, `REVOKE_KEEPER`, `OWNER_RECOVERY_UNWIND`, `PHOENIX_WITHDRAW_TO_CUSTODY`, `OWNER_WITHDRAW_SPL`, and live keeper cycles to `vida_managed.so` with Ed25519 + prepared-bytes + verified receipt checks and cumulative withdrawal reservations.
- **Scoped Idempotency, Safe Reconciliation & Size-Aware Economics:** Enforced `UNIQUE(owner_address, idempotency_key)`, preserved `UNKNOWN_OUTCOME` until tx confirmation or expired-blockhash + unchanged state, removed hardcoded carry estimates, and added spot WSOL valuation + perp PnL + fee accounting (`settledFunding: null`).
- **Rust `vida_managed` Hardening (`programs/vida_managed/src/*`):** Added on-chain `PerpAssetMap` mark price extraction, Jupiter owner-policy `min_out_amount` floor, cumulative keeper caps (`LEN = 373`), restricted keeper perp actions, and strict CPI checks (`A1`–`A15`).
- **Hyperliquid Parity Precision & CI (`src/adapters/hyperliquid.ts`, `.github/workflows/ci.yml`, `docs/ACCEPTANCE_MAP.md`):** Enforced 5-sig-fig/`6 - szDecimals` prices and cross-chain hedge matching (`atomic: false`); added Rust tests to CI and mapped `FR01`–`NFR10`.

## Verified Commands (Post Code Edits)

- `cargo test -p vida_managed`: **3 passed, 0 failed** (`cargo build-sbf` `139K`)
- `npm run test:p4`: **1 passed** (Surfpool SBF + `A1`–`A15`)
- `npm run test:surfpool`: **8 passed** (`S2.1`–`S2.8`)
- `npm run test:e2e`: **1 passed (41.3s)** (integrated Trade + Managed + Hyperliquid desktop+mobile)
- `npm run typecheck`: **exit 0**; `npm test`: **53 passed, 0 skipped**; `npm run build`: **exit 0**

## Recorded Blockers & Next Authorization Step

- **Blocked / Non-Local Gates:** Deployed `P0`/`P2`, third-party extension `C09`, Phoenix capability onboarding authority, missing Phoenix margin/funding metadata, local deployer upgrade authority, and Hyperliquid EVM EIP-712 / `approveAgent` / Arbitrum bridge remain **BLOCKED**.
- **Exact Next Step:** Review `docs/EVIDENCE.md` deployment/authority plan and authorize specific Devnet/testnet infrastructure or EVM signer access before moving beyond local simulation.
