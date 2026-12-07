# VIDA capabilities and dependency evidence

**Initial state: documentation-only candidates; no package/runtime integration has been verified.** Do not change a row to verified based only on a documentation page, import, mock, compile or screenshot.

## Qualification levels

- UNVERIFIED: no adequate capability proof yet; record whether the design is only a hypothesis.
- NOT_BUILT: required VIDA behavior has no implementation yet.
- NOT_VALIDATED: a customer/economic claim has no validation evidence yet.
- DOCUMENTED: publisher describes the capability.
- BUILT: exact pinned artifacts compile and construct the relevant action.
- SIMULATED: declared simulator executed the path; record what was real versus modeled.
- EXECUTED_TEST: real permitted test deployment executed the path and state reconciled.
- EXECUTED_LIVE: explicitly authorized live execution, with exact scope and evidence.
- BLOCKED: known missing access, incompatible semantics or unavailable environment.
- UNSUPPORTED: deliberately not implemented.

These levels are evidence labels, not an automatic ladder to production permission. A local replay is not EXECUTED_TEST on a deployed network. Each row needs environment, asset, account mode, authority and operation scope.

## Initial matrix

| ID | Candidate capability | Initial status | Proof needed / source |
| --- | --- | --- | --- |
| C01 | Jupiter quote and raw swap instructions | DOCUMENTED | Quote exact size; validate mints/units/API access; simulation/execution evidence; https://developers.jup.ag/docs/api-reference/swap/build |
| C02 | Phoenix position and collateral reads | DOCUMENTED | Correct authority/account indexes, current mode, funding and order state; https://docs.phoenix.trade/sdk/accounts |
| C03 | Phoenix open/partial/full close | DOCUMENTED | Exact SDK/program, lots/ticks, real fill semantics and confirmed states; https://docs.phoenix.trade/phoenix/matching-engine/order-types |
| C04 | Phoenix program-derived authority onboarding | DOCUMENTED | Register correct authority; prove owner/keeper/unauthorized boundaries; https://docs.phoenix.trade/sdk/register |
| C05 | Phoenix CPI integration primitives | DOCUMENTED | Published primitives only; exact instruction composition and authority behavior need proof; https://docs.phoenix.trade/sdk/on-chain-programs |
| C06 | Venue collateral withdrawal | DOCUMENTED | Actual authority, queue/drop conditions, payout reconciliation; https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral |
| C07 | Atomic paired execution | UNVERIFIED | Hypothesis only: combined execution and explicit final-state checks; partial/no-op/stale-state adverse cases |
| C08 | Phoenix public devnet or local program artifacts | UNVERIFIED | Confirm supported environment and exact program artifacts; do not invent a network |
| C09 | Wallet signing and transaction serialization | UNVERIFIED | Real supported wallet or instrumented test signer through normal UI flow; denied signature and expired transaction cases |
| C10 | Hyperliquid native agent actions | DOCUMENTED | Exact action scope, fresh signer/nonce handling, revoked permissions, real account address; https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint |
| C11 | Hyperliquid account modes | DOCUMENTED | Mode-aware balance normalization and margin reconciliation; https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes |
| C12 | Hyperliquid route in permitted test environment | UNVERIFIED | Exact spot/perp markets, permissions, account funding and full exit/withdraw capability |
| C13 | Solana + Hyperliquid coordination | UNVERIFIED | Persisted intents and compensation with actual fill/timeout evidence; no cross-chain rollback claim |
| C14 | Full Trade lifecycle | NOT_BUILT | P2/P3 normal user path with planning, approval, signing, execution and reconciliation |
| C15 | Full Managed lifecycle | NOT_BUILT | P4/P5 deposit, mandate, managed action, recovery, withdrawal and payout |
| C16 | End-user demand and economic viability | NOT_VALIDATED | Separate trader/depositor evidence, complete costs and size/capacity evaluation |
| C17 | VIDA managed custody and program integration | UNVERIFIED | Full deposit-trade-recovery-withdraw path and absence of alternate unauthorized paths; P4/P5 proof, not inferred from C05 |

## Dependency lock record — fill during P0

| Field | Current value |
| --- | --- |
| Work environment / OS | Not inspected |
| Antigravity surface and version | Not inspected |
| Node / package manager / runtime | Not selected |
| Frontend and API framework | Not selected |
| Solana client and wallet integration | Not selected |
| Jupiter API schema/version | To verify against supported route |
| Phoenix SDK exact version and program identity | To verify |
| Rust / program framework / test runtime | To verify if required by capability |
| Hyperliquid SDK/API and account modes | P6 qualification; do not preinstall |
| Dependency override and rationale | None |
| Lockfile owner | Implementation owner, not yet assigned |
| Validation evidence | None |

For each selected dependency record: official publisher/source, exact version or immutable revision, exports actually used, peers, supported runtime, license, reproducible install command, proof command and evidence ID. Verify wallet signing and serialization after any relevant change. Check the dependency graph for incompatible duplicate client versions; an override is not proof of compatibility.

Use targeted installs, not a speculative bundle of all future SDKs. Do not install from an unreviewed moving Git branch or silently update the entire stack. Do not transplant Axiom's SDK 2.91.0 into VIDA.

Current migration example: Velocity's documentation describes a different deployment and collateral/feature semantics from Drift. If evaluating it, qualify it separately; do not reuse old Drift addresses or USDC assumptions. https://docs.velocity.exchange/developers/migrate-from-drift

## Evidence refresh

Requalify affected rows when package/program/API, account mode, supported network, signer model or relevant execution rules change. Runtime market/account freshness is checked on every action; saved documentation evidence is not a live state snapshot.

