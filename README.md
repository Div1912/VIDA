# VIDA

**VIDA** is a funding-strategy platform combining a direct **Trade** terminal with individually **Managed** strategy accounts. Both modes share a single deterministic accounting, planning, and execution engine while keeping account controllers, signing authority, and custody boundaries strictly separate.

---

## Product Scope

- **Trade Mode:** User-selected basis and funding-rate strategies with amount-aware net economics, explicit slippage/cost projections, wallet signing, and full close-to-payout withdrawal tracking.
- **Managed Mode:** Individual owner-attributed accounts and policy mandates (`MANUAL`, `SUGGEST`, `DELEGATED`), deterministic risk/margin guards, idempotent keeper operations, and owner pause/revocation/recovery flows.
- **Truthful Lifecycle & Accounting:**
  - Exact integer atomic arithmetic (`bigint`) with explicit rounding modes (`FLOOR`, `CEIL`, `TRUNC`).
  - Capital-flow-adjusted Net PnL (`endingEquity - startingEquity - externalContributions + externalDistributions`) — deposits and withdrawals are never counted as gains.
  - Independent state machines for strategy lifecycle, operation lifecycle, order state, transaction finality, hedge/margin policy, data freshness, authority, and multi-stage withdrawals.
  - Fail-closed authorization: `BLOCKED` or `ABSTAIN` decisions and unproven route capabilities cannot authorize execution.

---

## Architecture (`src/domain/`)

| Module | Responsibility |
| --- | --- |
| [`types.ts`](src/domain/types.ts) | Canonical asset identities, modes, policy limits, and independent state dimensions |
| [`money.ts`](src/domain/money.ts) | Exact `bigint` division, rational scaling, lot-increment rounding, and decimal conversion |
| [`accounting.ts`](src/domain/accounting.ts) | Capital-flow-adjusted Net PnL, residual base exposure, and idempotent fill/funding attribution |
| [`strategy.ts`](src/domain/strategy.ts) | Strategy lifecycle transitions (`PROPOSED → OPEN → CLOSED`) and independent hedge vs. margin evaluation |
| [`coordinator.ts`](src/domain/coordinator.ts) | Deterministic decision gate, idempotency conflict enforcement, `UNKNOWN` reservation retention, and withdrawals |
| [`replay.ts`](src/domain/replay.ts) | Multi-event deterministic replay engine reconciling equity Net PnL against decomposed PnL and fees |
| [`service.ts`](src/domain/service.ts) | Application service boundary and canonical UI/API projections (`submitted: false` on blocked/abstained decisions) |

---

## Stack & Dependencies

- **Runtime & Store:** Node.js `v24.15.0` (`node:sqlite` WAL + savepoints), TypeScript (`5.7.2`, strict ESM)
- **Web App:** Next.js `15.5.12`, React `19.3.1`, Tailwind CSS `4.3.5`, `@wallet-standard/app` `1.1.1`, `@solana/wallet-standard-features` `1.5.0`
- **Solana Client & Perpetuals:** `@solana/kit` `8.6.0`, `@solana/sysvars` `8.6.0`, `@ellipsis-labs/rise` `0.13.0`
- **Spot Routing (Candidate):** Jupiter Swap V2 (`api.jup.ag/swap/v2`)
- **On-Chain Program (`programs/vida_managed`):** Rust `1.100.1`, Agave CLI `4.4.2`, `cargo-build-sbf` `4.5.0`, `solana-program` `=2.2.1`, `borsh` `=1.5.7` (WSL2 Ubuntu `24.04.2 LTS`, tested against Surfpool `1.9.0`)

---

## Current Status

| Phase | Status | Summary |
| --- | --- | --- |
| **P0 — Foundation & Route Qualification** | Blocked (Deployed) / Simulated (Surfpool) | `@solana/kit@8.6.0` & `@ellipsis-labs/rise@0.13.0` pinned; Jupiter Swap V2 + Phoenix localnet fixture qualified on local Surfpool `1.9.0`; deployed Devnet/Testnet routes remain **BLOCKED**. |
| **P1–P3 — Local Trade Application (Frozen)** | Verified Locally (`SIMULATED`) | Deterministic domain/accounting (`src/domain/`), `VidaSqliteStore` + App Router Trade UI (`app/`, `src/runtime/`, `components/`), crash-safe atomic settlement, wallet challenge auth, `40/40` `npm test`, `8/8` `npm run test:surfpool`, `1/1` Playwright E2E (`C09` extension signing remains `SIMULATED`). |
| **P4.1 — Managed Custody & Keeper Program** | Verified Locally (`SIMULATED`) | `programs/vida_managed` + `src/managed/` SBF binary proves non-pooled Custody PDAs, owner-only external withdrawal, pause/revocation recovery, CPI allowlists, and 11 adverse rejections on local Surfpool (`3/3` Cargo tests, `npm run test:p4`). |
| **P4.2–P7 — Keeper Runtime & Parity** | Planned | P4.2 off-chain keeper wiring, P5 hardening, P6 Hyperliquid parity, and deployed test/live promotion (gated on deployed authorization). |

---

## Documentation

- [Product Specification](VIDA_PRODUCT.md)
- [Domain & Execution Contracts](docs/DOMAIN_AND_EXECUTION.md)
- [Build Phases & Gates](docs/BUILD_PHASES.md)
- [Capability Matrix](docs/CAPABILITY_MATRIX.md)
- [Project Status](docs/STATUS.md) & [Evidence Register](docs/EVIDENCE.md)
- [Decisions Register](docs/DECISIONS.md)

---

*Note: Real-fund transactions, public managed deposits, and production deployment are not authorized without explicit release approval.*
