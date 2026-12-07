# VIDA acceptance map

**Baseline:** specification only; all requirements are **NOT STARTED**. No capabilities are verified.

Trace [product requirements](../VIDA_PRODUCT.md) through [phases](BUILD_PHASES.md) and [domain contracts](DOMAIN_AND_EXECUTION.md); attach proof in [EVIDENCE.md](EVIDENCE.md). This adds no scope or duplicate test suite.

Evidence identifies requirement, revision, environment/account/authority, path, expected/observed result, test counts, and trace/receipt. Separate documentation, implementation, runtime, and replay; shared evidence is allowed. Fixtures cannot clear integration or authority gates.

## Functional requirements

| Requirement | Owning phase(s) | Concrete required evidence | Current P7 status |
| --- | --- | --- | --- |
| FR01 Account onboarding | P0, P2–P6 | Correct account identity, owner, signers, permissions, and custody display through actual onboarding; unsupported account modes rejected. | **SIMULATED_LOCAL** (`S2.4`, E2E desktop/mobile Trade + Managed `InitializeAccount`; deployed Devnet & HL onboarding **BLOCKED**) |
| FR02 Deposits/balances | P2–P6 | Authorized test transfer reconciles to the intended account; pending, reserved, and available balances remain distinct. | **SIMULATED_LOCAL** (`S2.1`, `S2.4`–`S2.5`, E2E `OwnerDepositSpl`; live Devnet/HL **BLOCKED**) |
| FR03 Discovery | P0, P3, P6 | Canonical asset/route metadata, eligibility, funding cadence, liquidity, and freshness come from qualified sources; unavailable data is explicit. | **SIMULATED_LOCAL (Solana) / READONLY_LIVE (Hyperliquid `/info`)** (`P6.5`, Phoenix funding explicitly `UNAVAILABLE_IN_LOCAL_FIXTURE`) |
| FR04 Net-carry planning | P1, P3, P5, P6 | Amount-specific quantities, capital, costs, and assumptions reconcile; unknown costs remain unknown; user constraints reach the plan. | **SIMULATED_LOCAL** (`P1.7`, `P3.7`, `P5.2` size-aware costs + null funding check, `P6.3`–`P6.4`) |
| FR05 Paired entry | P2, P3, P5, P6 | Normal intent-to-signing flow produces actual fills and reconciled leg inventories; second-leg failure/uncertainty exposes exact residual risk. | **SIMULATED_LOCAL** (`S2.1`, `S2.3`, E2E partial rejection recovery; HL EVM writes **BLOCKED**) |
| FR06 Monitoring | P1, P3, P5, P6 | Position/equity snapshots reconcile funding, costs, margin, quantities, and complete net result without duplicated income. | **SIMULATED_LOCAL** (`P1.2`, `P1.8`, `P3.1`, `P5.1` spot/perp/fee accounting; incomplete venue margin/funding flagged) |
| FR07 Management | P3–P6 | Manual and delegated interventions obey current policy/authority; owner override resolves competing actions and stale plans. | **SIMULATED_LOCAL** (`npm run test:p4` `A1`–`A15`, `P4.10`–`P4.12`, `P5.3`–`P5.4`, E2E Managed) |
| FR08 Full/partial exits | P2, P3, P5, P6 | Actual reductions match requested quantities; cancellation races, dust, fees, and residual inventory remain reconciled. | **SIMULATED_LOCAL** (`S2.5`, E2E 50% HALF + 100% FULL exit, `P4.12`) |
| FR09 Withdrawals | P3, P5, P6 | Reserved capital progresses through unwind/queue/settlement to verified beneficiary receipt; partial or dropped delivery remains outstanding. | **SIMULATED_LOCAL** (`S2.5`, `P5.5` cumulative reservation, E2E `EXACT_NET` + `ALL` + `OwnerWithdrawSpl`) |
| FR10 Permissions/recovery | P3–P6 | Expiry, revoke, pause, and independent owner recovery work at the claimed layer; existing positions remain visible. | **SIMULATED_LOCAL** (`npm run test:p4`, `P5.4`, E2E Managed pause/recovery) |
| FR11 Managed accounts | P4, P5 | Separate beneficiary-specific account, balances, liabilities, authority, and capital operations; no cross-user collateral or share issuance. | **SIMULATED_LOCAL** (`P4` SBF per-owner PDAs + `A1` cross-owner block, `P5.1`, E2E Managed) |
| FR12 Managed operation | P5 | Authorized allocation, hold/idle, adjustment, and unwind survive keeper restarts and partial failures without duplicate exposure. | **SIMULATED_LOCAL** (`P5.2`–`P5.3` non-nonce-only restart recovery; `npm run test:p4` live SBF CPIs) |
| FR13 Receipts/exports | P2, P3, P5–P7 | Trace/export links intent, authority, fills, costs, transactions, outcomes, and unresolved obligations through consistent identifiers. | **SIMULATED_LOCAL** (`S2.4`, `S2.7`, E2E verified settlement receipt & Managed `txSignature` receipts) |
| FR14 Responsive UX | P3, P5, P7 | Mobile approval, status, close, withdrawal, and permission-recovery journeys work with real application state. | **VERIFIED_BROWSER_SIMULATED** (E2E `390x844` mobile & `1440x900` desktop across Trade + Managed + Parity) |
| FR15 Hyperliquid parity | P0, P6, P7 | Required terminal operations work in a qualified environment; mode, authority, margin, and recovery differences have explicit evidence. | **PARTIAL_BLOCKED** (`/info` & `1h`/sig-fig sizing verified `P6.1`–`P6.5`; `/exchange` writes, `approveAgent`, bridge **BLOCKED**) |
| FR16 Operational visibility | P0, P3, P5–P7 | Unsupported/stale/blocked/paused/unknown states expose accurate effects and permitted next actions instead of fabricated success. | **VERIFIED_LOCAL** (`S2.3`, `S2.6`, `S2.8`, E2E `BLOCKED` & `501` HL guards) |

## Nonfunctional requirements

| Requirement | Owning phase(s) | Concrete required evidence | Current P7 status |
| --- | --- | --- | --- |
| NFR01 Exact calculations | P1, P6 | Unit, sign, multiplier, rounding, fee, and equity cases match independently computed expectations for each qualified adapter. | **VERIFIED** (`P1.1`–`P1.3`, `P6.3` `szDecimals` & 5-sig-fig price precision) |
| NFR02 Idempotency | P1, P2, P5, P6 | Lost-response retries, duplicate events, and restarts preserve one economic action; unknown outcomes reconcile before replacement. | **VERIFIED** (`P3.5`–`P3.6`, `S2.6`–`S2.7`, `P5.3` scoped `(owner, key)` + non-nonce-only reconciliation) |
| NFR03 Enforcement | P4, P6 | Direct bypass-negative calls are rejected by the claimed program/venue layer; service-only restrictions are disclosed. | **VERIFIED_LOCAL_SBF** (`cargo test` `3/3`, `npm run test:p4` `A1`–`A15` on Surfpool, `P4.10` trust table) |
| NFR04 Freshness/modes | P1, P3, P5, P6 | Stream gaps, stale observations, and supported account modes produce correct resynchronization and balance interpretation. | **VERIFIED** (`P1.13`, `P5.2` stale check, `P6.2` HL `default` split mode) |
| NFR05 Truthful UI state | P1, P3, P5, P7 | UI follows authoritative domain state: blocked plans cannot submit; unknown/partial outcomes cannot appear completed. | **VERIFIED_BROWSER_SIMULATED** (`P1.9`, E2E Trade + Managed + HL `501` block UI) |
| NFR06 Secret protection | P0, P4, P6, P7 | Source/configuration and runtime-log checks verify secret handling without exposing credentials in evidence. | **VERIFIED** (test signers fixture/ephemeral only; zero private keys or API secrets committed; `.gitignore` covers `.local/`) |
| NFR07 Accessibility | P3, P5, P7 | Keyboard, focus, labels, errors, and representative mobile action/recovery flows are behaviorally checked. | **VERIFIED_BASIC_RESPONSIVE** (visible labels, high-contrast status banners, zero overflow at `390x844` & `1440x900` in Chromium E2E) |
| NFR08 Evidence completion | P0–P7 | Requirement-linked traces and nonzero relevant behavior tests support completion; failures/skips remain explicit. | **VERIFIED_LOCAL** (`53/53` `npm test`, `3/3` Cargo, `8/8` Surfpool, `1/1` P4 SBF, `1/1` Playwright E2E, `0` skipped) |
| NFR09 Environment claims | P0, P2, P4, P6 | Capability proof names the actual deployment/network and code revision; replay never substitutes for live adapter behavior. | **VERIFIED** (`LOCAL TEST ENVIRONMENT` / `DEPLOYED P0/P2: BLOCKED` banners + honest matrix labels) |
| NFR10 Incident/withdrawal state | P3, P5–P7 | Owner sees outstanding amounts, blocked stage, known effects, final payout evidence, and available recovery. | **VERIFIED_LOCAL** (`S2.5`, `P5.5`, E2E Trade & Managed withdrawal & recovery) |

## Gates that cannot be substituted

**P2 requires the real Solana normal user path** in a qualified, authorized test environment: intent/constraints → decision/policy → fresh quote → actual wallet signature → submission → confirmation → reconciled paired position → actual close. A DB-inserted approval proves only downstream execution; an open wallet prompt proves no signature. Intended strategy legs cannot be replaced by simulated holdings.

**P4 requires direct bypass-negative proof.** Invoke the program/venue without the protective UI/server. Rejection must occur at the claimed enforcement layer. Cover applicable amount, destination, program/asset, price/output, expiry, replay, and revocation boundaries using authorized test assets.

## Completion and scope control

Record support by route, operation, environment, account mode, and authority in [CAPABILITY_MATRIX.md](CAPABILITY_MATRIX.md). Hyperliquid Managed capabilities need separate qualification before exposure; terminal parity does not establish delegated-management support.

The **full initial platform cannot be complete while a required route or requirement is unsupported, blocked, skipped, or unproven**. Disabling its UI does not complete it. Preserve the blocker until proven or an explicitly accepted scope change enters [DECISIONS.md](DECISIONS.md) and the canonical product/phase map. Public real-fund deployment remains separately authorized.
