# VIDA status

**Updated:** 2026-12-07  
**Active Gate:** P1 **PASSED** (`19/19`); P2 Local Surfpool Vertical Slice & Execution Hardening **SIMULATED (LOCAL PASS; DEPLOYED P0/P2 REMAIN BLOCKED)**

## Summary of Current State

- **P1 Core Domain (`19/19` preserved):** Exact integer arithmetic, capital-flow-adjusted Net PnL, aggregate balance reservation integrity, operation-specific `ENTER_PAIR` / `EXIT_PAIR` / `WITHDRAW` authorization, fail-closed `StrategyApplicationService` (authoritative state required `422`, owner verification `403`, trusted capability registry), closed-position invariants, and economic event deduplication all pass.
- **Corrected P2 Funding Strategy & Execution Hardening:**
  - `src/adapters/jupiter-spot.ts` + `src/adapters/phoenix-perp.ts` + `src/execution/p2-local-slice.ts` corrected from the prior flawed `5e38248` slice (which erroneously sold SOL into USDC on entry and used synthetic position state).
  - Entry (`ENTER_PAIR`) buys SOL with cloned mainnet `USDC` (`EPjFW...`) via Jupiter Swap V2 (filtered to direct Raydium CLMM / Meteora DLMM pools on Surfpool) and sizes Phoenix `SOL-PERP SHORT` from actual swap SOL output (`walletDelta + fee + netRentLocked`) floored to `0.01 SOL` lots (`161,103,243` lamports -> `-16` lots / `-160,000,000` atoms, exact `1,103,243` atom residual, verified `WITHIN_POLICY`).
  - Exit (`EXIT_PAIR`) executes `OrderFlags.ReduceOnly` Phoenix close (`-16 -> 0` lots) and sells ONLY attributed spot SOL back to `USDC`, keeping `>10.32 SOL` unrelated wallet SOL untouched except `34,512` lamports tx fees.
  - Confirmation alone leaves `uiLabel === 'CONFIRMED_RECONCILING'` until post-execution positions and balances reconcile (`reconcileTerminal('SUCCEEDED', 'CONFIRMED', { postconditionsVerified: true })`). Separate `spotTxSignature` and `perpTxSignature` are recorded prior to broadcast. Delegated automation is blocked while paused (`DELEGATED_BLOCKED_WHILE_PAUSED`) and on `WITHDRAW` (`DELEGATED_CANNOT_WITHDRAW`).
- **Task 7 Verification (Withdrawal Cooldown & Browser-Wallet Handoff):**
  - Verified Phoenix 150-slot withdrawal cooldown against local Surfpool (`earlyWithdrawRejected: true`), `surfnet_timeTravel` (+155 slots), and exact `1,000,000` `fakeUsdc` (`CN3tY...`) withdrawal (`PAID`, kept distinct from strategy `CLOSED`).
  - Verified `src/wallet/wallet-handoff.ts` (`handoffLegForWalletSignature`, `renderTruthfulBrowserStatus`, `WalletSigningRejectedError`): wallet signature decline leaves `submitted: false` without fabricating signatures or completions.

## Latest Commands & Results

- `npm run typecheck`: `tsc --noEmit` -> **exit 0**
- `npm test`: `tsx --test tests/*.test.ts` -> **26 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19` + `P2.1`–`P2.7`, offline CI-safe)
- `npm run test:surfpool`: `tsx --test scripts/p2-surfpool-integration.test.ts` -> **3 passed, 0 failed, 0 skipped** (`S2.1`–`S2.3` on live Surfpool `1.9.0`, `http://127.0.0.1:8899`)
- `npx tsx scripts/p2-local-vertical-slice.ts`: **exit 0** (reconciled receipt in `docs/EVIDENCE.md`; Surfpool daemon stopped cleanly afterward)

## Changed Paths

- `package.json`, `docs/{STATUS,EVIDENCE,CAPABILITY_MATRIX,DECISIONS}.md`
- `src/domain/{types,coordinator,service}.ts`, `src/adapters/{rpc,jupiter-spot,phoenix-perp}.ts`
- `src/wallet/wallet-handoff.ts`, `src/execution/p2-local-slice.ts`
- `scripts/{p2-local-vertical-slice.ts,p2-surfpool-integration.test.ts}`, `tests/{p1-defects-regression,p1-gate-completeness,p1-service-projection,p2-execution-regression}.test.ts`
- Local `.local/`, private keys, `.so` artifacts, and `node_modules/` remain untracked.

## Blockers & Exact Next Action

- **Blockers:** Deployed Devnet/Testnet P0/P2 route remains **BLOCKED** (no public Phoenix Devnet perp market; unmodified mainnet-fork requires external onboarding co-signer; Velocity Devnet lacks `dUSDT` faucet ID). No real-fund or mainnet execution authorized.
- **Next Action:** Commit and push non-secret fixes/tests/docs on GitHub CI and proceed only per user direction for deployed P2 venue access or P3/P4 scoped work.
