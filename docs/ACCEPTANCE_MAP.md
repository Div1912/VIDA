# VIDA acceptance map

**Baseline:** specification only; all requirements are **NOT STARTED**. No capabilities are verified.

Trace [product requirements](../VIDA_PRODUCT.md) through [phases](BUILD_PHASES.md) and [domain contracts](DOMAIN_AND_EXECUTION.md); attach proof in [EVIDENCE.md](EVIDENCE.md). This adds no scope or duplicate test suite.

Evidence identifies requirement, revision, environment/account/authority, path, expected/observed result, test counts, and trace/receipt. Separate documentation, implementation, runtime, and replay; shared evidence is allowed. Fixtures cannot clear integration or authority gates.

## Functional requirements

| Requirement | Owning phase(s) | Concrete required evidence | Initial status |
| --- | --- | --- | --- |
| FR01 Account onboarding | P0, P2–P6 | Correct account identity, owner, signers, permissions, and custody display through actual onboarding; unsupported account modes rejected. | NOT STARTED |
| FR02 Deposits/balances | P2–P6 | Authorized test transfer reconciles to the intended account; pending, reserved, and available balances remain distinct. | NOT STARTED |
| FR03 Discovery | P0, P3, P6 | Canonical asset/route metadata, eligibility, funding cadence, liquidity, and freshness come from qualified sources; unavailable data is explicit. | NOT STARTED |
| FR04 Net-carry planning | P1, P3, P5, P6 | Amount-specific quantities, capital, costs, and assumptions reconcile; unknown costs remain unknown; user constraints reach the plan. | NOT STARTED |
| FR05 Paired entry | P2, P3, P5, P6 | Normal intent-to-signing flow produces actual fills and reconciled leg inventories; second-leg failure/uncertainty exposes exact residual risk. | NOT STARTED |
| FR06 Monitoring | P1, P3, P5, P6 | Position/equity snapshots reconcile funding, costs, margin, quantities, and complete net result without duplicated income. | NOT STARTED |
| FR07 Management | P3–P6 | Manual and delegated interventions obey current policy/authority; owner override resolves competing actions and stale plans. | NOT STARTED |
| FR08 Full/partial exits | P2, P3, P5, P6 | Actual reductions match requested quantities; cancellation races, dust, fees, and residual inventory remain reconciled. | NOT STARTED |
| FR09 Withdrawals | P3, P5, P6 | Reserved capital progresses through unwind/queue/settlement to verified beneficiary receipt; partial or dropped delivery remains outstanding. | NOT STARTED |
| FR10 Permissions/recovery | P3–P6 | Expiry, revoke, pause, and independent owner recovery work at the claimed layer; existing positions remain visible. | NOT STARTED |
| FR11 Managed accounts | P4, P5 | Separate beneficiary-specific account, balances, liabilities, authority, and capital operations; no cross-user collateral or share issuance. | NOT STARTED |
| FR12 Managed operation | P5 | Authorized allocation, hold/idle, adjustment, and unwind survive keeper restarts and partial failures without duplicate exposure. | NOT STARTED |
| FR13 Receipts/exports | P2, P3, P5–P7 | Trace/export links intent, authority, fills, costs, transactions, outcomes, and unresolved obligations through consistent identifiers. | NOT STARTED |
| FR14 Responsive UX | P3, P5, P7 | Mobile approval, status, close, withdrawal, and permission-recovery journeys work with real application state. | NOT STARTED |
| FR15 Hyperliquid parity | P0, P6, P7 | Required terminal operations work in a qualified environment; mode, authority, margin, and recovery differences have explicit evidence. | NOT STARTED |
| FR16 Operational visibility | P0, P3, P5–P7 | Unsupported/stale/blocked/paused/unknown states expose accurate effects and permitted next actions instead of fabricated success. | NOT STARTED |

## Nonfunctional requirements

| Requirement | Owning phase(s) | Concrete required evidence | Initial status |
| --- | --- | --- | --- |
| NFR01 Exact calculations | P1, P6 | Unit, sign, multiplier, rounding, fee, and equity cases match independently computed expectations for each qualified adapter. | NOT STARTED |
| NFR02 Idempotency | P1, P2, P5, P6 | Lost-response retries, duplicate events, and restarts preserve one economic action; unknown outcomes reconcile before replacement. | NOT STARTED |
| NFR03 Enforcement | P4, P6 | Direct bypass-negative calls are rejected by the claimed program/venue layer; service-only restrictions are disclosed. | NOT STARTED |
| NFR04 Freshness/modes | P1, P3, P5, P6 | Stream gaps, stale observations, and supported account modes produce correct resynchronization and balance interpretation. | NOT STARTED |
| NFR05 Truthful UI state | P1, P3, P5, P7 | UI follows authoritative domain state: blocked plans cannot submit; unknown/partial outcomes cannot appear completed. | NOT STARTED |
| NFR06 Secret protection | P0, P4, P6, P7 | Source/configuration and runtime-log checks verify secret handling without exposing credentials in evidence. | NOT STARTED |
| NFR07 Accessibility | P3, P5, P7 | Keyboard, focus, labels, errors, and representative mobile action/recovery flows are behaviorally checked. | NOT STARTED |
| NFR08 Evidence completion | P0–P7 | Requirement-linked traces and nonzero relevant behavior tests support completion; failures/skips remain explicit. | NOT STARTED |
| NFR09 Environment claims | P0, P2, P4, P6 | Capability proof names the actual deployment/network and code revision; replay never substitutes for live adapter behavior. | NOT STARTED |
| NFR10 Incident/withdrawal state | P3, P5–P7 | Owner sees outstanding amounts, blocked stage, known effects, final payout evidence, and available recovery. | NOT STARTED |

## Gates that cannot be substituted

**P2 requires the real Solana normal user path** in a qualified, authorized test environment: intent/constraints → decision/policy → fresh quote → actual wallet signature → submission → confirmation → reconciled paired position → actual close. A DB-inserted approval proves only downstream execution; an open wallet prompt proves no signature. Intended strategy legs cannot be replaced by simulated holdings.

**P4 requires direct bypass-negative proof.** Invoke the program/venue without the protective UI/server. Rejection must occur at the claimed enforcement layer. Cover applicable amount, destination, program/asset, price/output, expiry, replay, and revocation boundaries using authorized test assets.

## Completion and scope control

Record support by route, operation, environment, account mode, and authority in [CAPABILITY_MATRIX.md](CAPABILITY_MATRIX.md). Hyperliquid Managed capabilities need separate qualification before exposure; terminal parity does not establish delegated-management support.

The **full initial platform cannot be complete while a required route or requirement is unsupported, blocked, skipped, or unproven**. Disabling its UI does not complete it. Preserve the blocker until proven or an explicitly accepted scope change enters [DECISIONS.md](DECISIONS.md) and the canonical product/phase map. Public real-fund deployment remains separately authorized.
