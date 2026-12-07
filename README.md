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

- **Runtime:** Node.js `>=20.18.0`, TypeScript (strict ESM)
- **Solana Client:** `@solana/kit` `8.6.0`, `@solana/sysvars` `8.6.0`
- **Phoenix Perpetuals SDK:** `@ellipsis-labs/rise` `0.13.0`
- **Spot Routing (Candidate):** Jupiter Swap V2 (`api.jup.ag/swap/v2`)

---

## Current Status

| Phase | Status | Summary |
| --- | --- | --- |
| **P0 — Foundation & Route Qualification** | In Progress (Blocked) | `@solana/kit` & `@ellipsis-labs/rise` pinned; Solana devnet transport/finality proven; mainnet Phoenix SBF artifacts inspected. Blocked on devnet perp/spot test environment qualification. |
| **P1 — Domain, Accounting & Contracts** | Implemented | Core domain, accounting, lifecycle, coordinator, deterministic replay, and service projection implemented in `src/domain/`. |
| **P2–P7 — Execution, Managed & Parity** | Planned | Gated on P0 test-environment qualification and P1–P6 phase gates. |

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
