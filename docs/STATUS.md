# VIDA project state

**Updated:** 2026-12-07. **Repository state:** **P1 PASSED** (`14/14` deterministic domain/accounting/lifecycle/service tests). **P0 remains BLOCKED** (Devnet SOL transport & Raydium Devnet `dwSOL/dUSDC` swaps passed; Velocity + Raydium `SOL/dUSDT` paired Devnet route blocked; Phoenix perp Devnet/Windows LiteSVM blocked). **P2 not started.**

## Active work

- **P1 Gate:** **PASSED** (`src/domain/*`, `tests/p1-*.test.ts` — `14/14` passed, `0` skipped, `tsc --noEmit` exit `0`).
- **P0 Gate:** **BLOCKED** — awaiting resolution of Devnet perp+spot test environment before starting P2.
- **Owner:** implementation owner.
- **Exact next action:** Obtain Velocity's documented Devnet `<FAUCET_PROGRAM_ID>` (to mint `dUSDT` `GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6` + seed a Raydium Devnet `SOL/dUSDT` CPMM pool) and run the Linux-native SDK (`yellowstone-grpc` / `litesvm`) in WSL2 Ubuntu, **or** provide Phoenix SBF artifacts in WSL2 Ubuntu.

## P0 Qualification Summary

1. **Devnet SOL transport:** **PASSED** (`CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop`, finalized tx `5LvaYy...WiHe9S`, slot `530420876`, reconciled).
2. **Velocity Devnet (`@velocity-exchange/sdk@0.27.0` in `.local/qualify-velocity-raydium/`):**
   - `vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P` executable on Devnet; `SOL-PERP` (`FDejXbUrSy6zayBCL5xuk2SXLHZgr8ppfFTLcHbyJorY`) decoded `Active`, `order_step_size=100000`, `order_tick_size=10`, `quote_spot_market_index=0` (`dUSDT` `GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`), `oracle_source=PythLazer`.
   - **Blockers:** (a) `@triton-one/yellowstone-grpc@6.0.0` fails to load on Windows x64 Node (`win32-x64-msvc` missing); browser build throws `AnchorProvider is not supported` on `VelocityClient`. (b) `<FAUCET_PROGRAM_ID>` for `dUSDT` is omitted from docs/SDK (`docs.velocity.exchange/developers/velocity-sdk/setup.md`), blocking `dUSDT` mint/deposit/order/withdraw proofs.
3. **Raydium Devnet (`@raydium-io/raydium-sdk-v2@0.2.88-alpha`):**
   - Devnet programs (`CLMM`, `CPMM`, `AMM_V4`, `Router`) verified executable. Forward (`4Q8JZ4...8Nypf`) + reverse (`3PjT7V...zJF`) CLMM swaps confirmed and reconciled on `dwSOL/dUSDC` (`FXAXqgjNK6JVzVV2frumKTEuxC8hTEUhVTJTRhMMwLmM`).
   - **Blocker:** `0` Devnet pools exist for `SOL/dUSDT` (`GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`); creating a seeded `SOL/dUSDT` CPMM pool requires `dUSDT`.
4. **Phoenix + Jupiter (preserved):** Mainnet-only Jupiter V2 reads + dumped Phoenix `.so` artifacts in `.local/phoenix-artifacts/` (Windows `litesvm` blocked on missing `win32-x64-msvc`).

## Changed source map

- `src/domain/{types,money,accounting,coordinator,strategy,replay,service}.ts`
- `tests/{p1-domain,p1-replay-lifecycle,p1-gate-completeness,p1-service-projection}.test.ts` (local-only per `.gitignore`)
- `.local/qualify-velocity-raydium/*` (isolated qualification workspace, gitignored)
