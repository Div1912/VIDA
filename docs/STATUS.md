# VIDA status

**Updated:** 2026-12-07  
**Active Gate:** P1 **PASSED** (`19/19` preserved + `16/16` P2/P3 safety & auth regressions = `35/35` offline); Scoped P3 Local Trade App **SIMULATED (LOCAL SURFPOOL + PLAYWRIGHT E2E PASS; DEPLOYED P0/P2 REMAIN BLOCKED)**

## Summary of Current State

- **Collateral Attribution & Single-Strategy Isolation (`src/domain/types.ts`, `src/runtime/trade-service.ts`, `src/persistence/sqlite-store.ts`):**
  - Strictly separated `plannedPerpCollateralAtomic`, `contributedPerpCollateralAtomic` (starts at `0n`; never initialized from request), `unrelatedVenueCollateralBeforeAtomic`, `withdrawnStrategyCollateralAtomic`, `attributableRemainingCollateralAtomic`, and `realizedPerpPnlAtomic`.
  - Deposit receipts deduplicate via SQLite `ledger_events` inside nested-safe savepoint transactions (`15 fakeUsdc` stays `15`, never `30`); pre-existing unrelated Phoenix collateral is protected on withdrawal; one active strategy per trader account is enforced (`409 ACTIVE_STRATEGY_ISOLATION_REQUIRED`).
- **Safe Recovery & Real Process-Restart Reconciliation (`src/runtime/trade-service.ts`, `src/adapters/rpc.ts`, `app/api/operations/reconcile/route.ts`):**
  - Separated `WALLET_REJECTED_PRE_SUBMIT`, `CONFIRMED_TX_FAILURE`, `UNKNOWN_TX_OUTCOME`, and `PARTIAL_EXECUTION`.
  - Any in-flight/unknown leg blocks unwind or replacement perp (`409 RECONCILIATION_REQUIRED_BEFORE_RECOVERY`) across process restarts until `reconcileInflightOperation` inspects on-chain confirmation status and blockheight expiry (`getSignatureStatuses` / `getBlockHeight`).
- **Wallet-Signed Challenge Auth & Strict Action Binding (`src/runtime/auth.ts`, `app/api/auth/*`, `app/api/**`, `src/wallet/browser-wallet-standard.ts`):**
  - Added single-use nonce/expiry Ed25519 `solana:signMessage` ownership challenges issuing SQLite-backed `HttpOnly` `vida_session` / Bearer tokens; removed request-body `userAddress` trust across all mutation routes; persisted/re-verified `prepared_action_bindings` + `policyVersion` + cross-account strategy ownership checks.
- **P3 Trade Features (`components/trade-terminal.tsx`, `src/runtime/trade-service.ts`):**
  - Added preview capital allocation, SOL reserve, live Phoenix taker fee/basis/gas disclosures, 50% partial & 100% full close (`EXIT_PAIR`), partial (`EXACT_NET`) & full (`ALL`) withdrawal, live mark monitoring, and Playwright desktop (`1440x900`) + mobile (`390x844`) verification.

## Latest Commands & Results

- `npm run typecheck`: **exit 0**
- `npm test`: **35 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19`, `P2.1`–`P2.12`, `P3.1`–`P3.4`)
- `npm run build`: **exit 0** (Next.js `15.5.12` + 10 App Router API handlers)
- `npm run test:surfpool`: **6 passed, 0 failed, 0 skipped** (`S2.1`–`S2.6`, including `S2.5` unrelated collateral + partial close/withdraw and `S2.6` real child-process restart timeout recovery)
- `npm run test:e2e`: **1 passed (23.0s)** in Chromium (`tests/e2e/trade-ui.spec.ts`)
- **Phantom v26.44.0 Local Probe:** Verified `bfnaelmomeimhlpmgjnjophhpkkoljpa` loads in isolated Chromium and creates a recovery-phrase wallet; `Developer Settings` exposes `Testnet Mode` (`Devnet`/`Testnet` proxies) + `Auto-Confirm on localhost` without a user-editable custom `http://127.0.0.1:8899` RPC URL setting or headless popup automation, so `C09` remains `SIMULATED`.

## Blockers & Exact Next Action

- **Limitations / Blockers:** Deployed Devnet/Testnet P0/P2 gates remain **BLOCKED**; `C09` live third-party extension signing against `127.0.0.1:8899` remains `SIMULATED`.
- **Exact Next Implementation Task:** Obtain permitted Devnet perp qualification or manual headed Phantom signing test against a permitted network before starting P4 managed custody vaults.
