# VIDA project state

**Updated:** 2026-12-07. **Repository state:** **P1 PASSED** (`19/19` tests including 5 defect regression tests). **P2 Local Vertical Slice PASSED on controlled Surfpool (`127.0.0.1:8899`)** using real Jupiter Swap V2 + Phoenix Perpetuals instructions. **Deployed P0/P2 gates remain BLOCKED** (distinct from local Surfpool evidence). Velocity development paused.

## Active work

- **P1 Gate:** **PASSED** (`src/domain/*`, `tests/p1-*.test.ts` — `19/19` passed, `0` skipped, `tsc --noEmit` exit `0`).
- **P2 Local Vertical Slice (`src/adapters/*`, `src/execution/p2-local-slice.ts`):** **PASSED locally on Surfpool 1.9.0** (`scripts/local-surfpool-init.ts` + `scripts/p2-local-vertical-slice.ts`): `ENTER_PAIR` -> Jupiter `SOL->USDC` + Phoenix `SOL-PERP` short (`-5` lots / `-0.05` SOL) -> `EXIT_PAIR` -> reverse Jupiter `USDC->SOL` + Phoenix `SOL-PERP` close (`0` lots, `0` USDC, `CLOSED`).
- **Deployed P0/P2 Gate:** **BLOCKED** — local Surfpool uses fixture localnet Phoenix authorities & seeded `fakeUsdc`/`phoenixCollateral`; deployed Devnet Phoenix perp environment and browser-wallet UI (`C09`) remain unproven.
- **Owner:** implementation owner.
- **Exact next action:** Add Phoenix `withdrawFunds` + 150-slot cooldown reconciliation and browser-wallet adapter (`C09`) to complete local P2/P3 trade withdrawal coverage, while keeping deployed P0/P2 gates explicitly separate.

## Reproducible Local Surfpool Command Sequence

1. Start Surfpool in WSL2: `surfpool start --network mainnet --ci --no-deploy --host 0.0.0.0 --port 8899`
2. Initialize Phoenix localnet fixture on Surfpool: `npx tsx scripts/local-surfpool-init.ts`
3. Run P2 local vertical slice: `npx tsx scripts/p2-local-vertical-slice.ts`
4. Run P1 unit/regression suite: `npm run typecheck && npm test`
