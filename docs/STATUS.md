# VIDA project state

**Updated:** 2026-12-07. **Repository state:** P0 remains **BLOCKED** (devnet SOL transport proof **PASSED**; Phoenix perp & devnet spot legs remain blocked). **P1** domain, accounting, coordinator, strategy lifecycle, deterministic replay, and service-projection layer implemented and passing (`11/11` tests).

## Active work

- **Active P1 status:** Core P1 domain + service projection (`src/domain/*`, `tests/p1-*.test.ts`) passing (`11/11`, `0` skipped). Next: P1 gate review or resolving P0 Phoenix/spot test environment (WSL2 Linux LiteSVM with dumped `.so`s vs. alternative documented Solana perp+spot test environment).
- **Owner:** implementation owner.
- **P0 integration blockers:**
  1. **Phoenix test environment:** `phoenix_eternal` (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`) and `phoenix_ember_program` (`EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`) are NOT deployed on devnet. Mainnet ELF `.so` artifacts are in `.local/phoenix-artifacts/`, but `litesvm@1.4.1` in `rise-public/ts` lacks a `win32-x64-msvc` native binding on Windows (`0` tests executed; Linux/WSL2 `bun >= 1.4.4` required).
  2. **Devnet spot leg:** Jupiter Swap V2 `/order` & `/build` are mainnet-only; devnet spot liquidity/execution remains unqualified.
  3. **Browser wallet / signing UI (C09):** Devnet transport uses CLI test keypair only; browser wallet signing/rejection not yet built.
- **Devnet funding/transport state:** **PASSED (transport only).** Persisted signer `CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop` (`20,000,000,000` lamports) transferred `1,000,000` lamports to `AWHEhdoeugcfcr4sNgxUTRoybVVrQM9bUBji41P1ZCEQ` on devnet (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`); finalized slot `530420876`, tx `5LvaYyhkgydC94DCL1Tub81Tgns2tya5XTZpEn3ZwTVw2su8DRRpvgbqG4B5Jwp34aVVNYCZTi3LeHeQftWiHe9S`, fee `5,000` lamports, reconciled (`senderDelta: -1005000`, `recipientDelta: +1000000`).
- **Phoenix artifact qualification state:** Dumped mainnet-beta `.so` artifacts in `.local/phoenix-artifacts/`; Windows LiteSVM blocked on missing `litesvm-win32-x64-msvc`.

## Settled direction

VIDA has Trade and Managed modes sharing accounting, planning and execution (`src/domain/*`). Jupiter (`api.jup.ag/swap/v2`) and Phoenix perpetuals (`@ellipsis-labs/rise@0.13.0`) are candidate Solana integrations; Hyperliquid parity is P6.

## Current evidence

- `npm run typecheck` (`tsc --noEmit`) -> exit `0`.
- `npm test` (`tsx --test tests/*.test.ts`) -> `11/11` passed (`0` failed, `0` skipped) using explicit deterministic fixtures.
- `npx tsx scripts/p0-devnet-transport.ts` -> exit `0` (finalized devnet SOL transfer + balance/fee reconciliation).

## Changed source map

- `src/domain/types.ts`, `src/domain/money.ts`, `src/domain/accounting.ts`, `src/domain/coordinator.ts`, `src/domain/strategy.ts`, `src/domain/replay.ts`, `src/domain/service.ts`
- `tests/p1-domain.test.ts`, `tests/p1-replay-lifecycle.test.ts`, `tests/p1-service-projection.test.ts`
- `scripts/p0-devnet-transport.ts`, `scripts/p0-phoenix-artifact-probe.ts`, `scripts/p0-rise-probe.ts`, `scripts/p0-jupiter-v2.ts`, `scripts/p0-verify.ts`
- `package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore`
