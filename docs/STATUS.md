# VIDA status

**Updated:** 2026-12-07  
**Active Gate:** P3 Local Trade **FROZEN (40/40 offline, 8/8 Surfpool, 1/1 Playwright E2E, Next.js build pass)**; **DEPLOYED P0/P2 REMAIN BLOCKED**; **`C09` REMAINS SIMULATED**

## P3 Freeze Summary

- **Exactly-Once Coordination & Crash-Safe Atomic Settlement (`src/domain/types.ts`, `src/persistence/sqlite-store.ts`, `src/runtime/trade-service.ts`):**
  - Per-account mutex (`withAccountLock`), explicit immutable `leg_attempts` table (`PREPARED`/`SIGNED`/`SUBMITTED`/`CONFIRMED`/`FAILED`/`EXPIRED`/`UNKNOWN`/`REJECTED_PRE_SUBMIT`), strict leg ordering, idempotent confirmed replay, confirmed-leg re-prepare blocks (`LEG_ALREADY_CONFIRMED`), and cumulative exit/withdrawal entitlement caps (`PENDING_EXIT_OPERATION_EXISTS`, `EXCEEDS_REMAINING_WITHDRAWAL_ENTITLEMENT`).
  - Merged receipt, ledger event, `leg_attempts`, strategy, operation, reservation, and withdrawal commits into single `runAtomicStoreMutation` transactions (`reloadFromStore()` on rollback); added pre-commit `VIDA_TEST_CRASH_POINT` `exit(137)` test hooks and `getSignaturesForAddress` + live Trader snapshot verification on blockhash expiry.
- **Conservative Price Bounds, Postconditions & External-Change Guards (`src/adapters/{phoenix-perp,rpc}.ts`, `src/runtime/trade-service.ts`, `src/wallet/browser-wallet-standard.ts`):**
  - Replaced wide/hardcoded bounds with `computeConservativePerpPriceBound` over live Phoenix ticks; enforced `SLIPPAGE_EXCEEDS_AUTHORIZED_BOUND`, `ADVERSE_MARKET_PRICE_OUTSIDE_BOUND`, `REFRESHED_QUOTE_OUTSIDE_APPROVED_BOUND`, and `PreflightSimulationError`.
  - Verified exact rounded perp lots, `< 1` lot hedge residual, zero unresolved orders, `marginPolicyState === 'UNKNOWN'` when venue margin schedule is missing (blocking open-position withdrawals), and non-clamped negative spot oversell (`ACCOUNTING_DISCREPANCY_OVERSOLD_SPOT`).
  - Blocked `ENTER_PAIR` when existing unrelated perp positions/orders exist; detected out-of-band external collateral/position drift (`PAUSED_RECONCILIATION`, revision bump, excluded from PnL/withdrawals); enforced strict `solana:localnet` wallet chain guard and `/api/state` session auth (`401`/`403` private, empty private arrays when unauthenticated).
- **P4 Handoff (`docs/P4_HANDOFF.md`):** Documented minimum on-chain proofs for per-user custody PDAs and trade-only delegate limits vs withdrawal authority.

## Verified Commands (Post Final Code Edit)

- `npm run typecheck`: **exit 0**
- `npm test`: **40 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19`, `P2.1`–`P2.12`, `P3.1`–`P3.9`)
- `npm run build`: **exit 0** (Next.js `15.5.12` + 10 API routes)
- `npm run test:surfpool`: **8 passed, 0 failed, 0 skipped** (`S2.1`–`S2.8`)
- `npm run test:e2e`: **1 passed (34.4s)** (Chromium E2E + `/api/state` `200`/`401`/`403` auth boundaries)

## Blockers & Next Action

- **Blockers:** Deployed Devnet/Testnet P0/P2 gates remain **BLOCKED**; Rust/Solana/Anchor toolchain not yet qualified; `C09` third-party extension signing remains **SIMULATED**.
- **Exact Next Action:** Execute `P4.1` in `docs/P4_HANDOFF.md` — qualify Rust/Solana/Anchor toolchain in WSL and verify a minimal non-pooled VIDA custody & trade-only delegate program on local Surfpool.
