# VIDA build phases

## Purpose and execution contract

VIDA includes the complete **Trade** and **Managed** products described in `VIDA_PRODUCT.md`. These phases organize dependencies and evidence; they are not deadline-driven cuts. Individual managed accounts are the baseline. A pooled product requires a recorded economic and ownership decision. Hyperliquid terminal parity remains a later route with its own qualification requirements.

All phases start **planned/unverified**. This package is a specification, not proof of deployed programs, supported environments, SDK compatibility, or working transactions.

For an initial session, read `AGENTS.md`, `docs/STATUS.md`, the relevant product and domain sections, and this phase's gate. For a resumed task, use the compact status and relevant diffs first. Read additional files only to answer a concrete question. Do not repeatedly rediscover the repository or duplicate `AGENTS.md` into another instruction file.

One writer owns each module at a time, and each owner has one active write task. Parallel work requires named file boundaries and an agreed contract; dependency and contract changes have one owner. Continue the authorized phase without repeated permission requests. Ask only for a missing decision, access, or authorization that materially blocks work. An unsupported route is a blocker to its gate, not permission to invent execution.

### Evidence and completion

Every gate needs evidence in `docs/EVIDENCE.md`: behavior, environment, inputs, observed result, relevant test command/count, and trace or receipt. Distinguish:

- **Documented:** a primary source describes a capability, with source and access date.
- **Implemented:** the installed code exposes the expected capability.
- **Runtime verified:** the intended flow worked in the named supported environment.
- **Replay/fixture:** controlled data exercised logic; this is not a live execution claim.

HTTP 200, source-text searches, a rendered page, an open wallet prompt, or an executor invoked directly cannot prove the complete product flow. Zero discovered tests is not a passing behavioral gate. Record skipped or blocked checks explicitly.

Public deployment and execution involving real funds require separate, explicit authorization. Never switch to mainnet because a test environment is unavailable. Prepare concrete, reviewable deployment materials before requesting release approval.

## P0 — Workspace, supported capabilities, and dependency locks

**Outcome:** a preserved baseline and one reproducible, compatible foundation.

Inspect the existing workspace, repository state, runtime, package manager, lockfile, wallet integration, and relevant instructions. Record existing failures before changes. Verify one minimal dependency set against published package metadata, actual exports/types, and current primary documentation. Install only what the chosen slice needs; do not install the entire roadmap.

Populate `docs/CAPABILITY_MATRIX.md` for intended venues, assets, environments, endpoints, credentials, read operations, transaction construction, simulation, signing, confirmation, and recovery. Mark each capability's proof level. Validate network reachability and test-asset availability before declaring a route executable.

**Gate:** reproducible install/build, preserved wallet baseline, a meaningful read, proof of the exact API used for the next transaction path, and a qualified permitted test environment with reachable endpoints, account funding/signing, assets for both intended strategy legs, and available close/withdraw mechanisms. A mainnet read plus a compiling transaction builder cannot clear the environment gate. Commit the lockfile and record verified versions. A compatibility override must be narrow and justified; never use `audit fix --force` as dependency repair. Historical Axiom version requirements are not VIDA pins.

If a candidate lacks the necessary environment/access, qualify another documented Solana candidate that preserves the product contract or record exactly what access is required. Do not claim the original route works. Leave the affected gate BLOCKED while continuing independent domain work; fixtures or local modeled venues cannot clear the deployed-route proof.

## P1 — Domain accounting, state, and contracts

**Outcome:** one authoritative model shared by both product modes.

Implement the contracts in `docs/DOMAIN_AND_EXECUTION.md`: intent and constraints, risk decision, plan, quote, authorization, transaction/order state, leg state, reconciliation, and accounting. Preserve venue-specific units and margin semantics. Distinguish pending, unknown, partial, failed, and confirmed outcomes.

Use deterministic replay for funding, basis movement, fees, collateral, partial fills, stale data, and recovery. Include negative funding and an incomplete hedge. Reconcile total-capital returns without counting deposits as gains or funding twice.

**Gate:** meaningful domain tests pass; abstain/blocked decisions cannot reach execution through the normal application path; user constraints reach the decision input; calculations and transitions have inspectable evidence. Any test that injects an approved decision is explicitly an executor test.

## P2 — One real Solana Trade vertical slice

**Outcome:** one complete supported Trade workflow using authorized test assets.

Carry an actual user intent through the normal decision and risk path, fresh quote, wallet signature, submission, venue confirmation, and reconciled position. Then close through the same supported execution system and reconcile the result. The selected slice must exercise the intended strategy legs, not silently replace a perp with a simulated balance.

Use only the test environment qualified in P0. If the protocol cannot support that path there, document the exact missing capability and resolve the environment decision before claiming completion.

**Gate:** actual signatures and confirmations, matched position/balance evidence, a functioning close, and correct refusal/cancellation states. Opening or approving a wallet prompt without producing the signature is incomplete. A mocked adapter can support development but cannot satisfy this gate.

## P3 — Complete Trade product

**Outcome:** the full direct-trading journey, not merely the P2 demonstration.

Implement product-specified discovery, amount-aware planning, cost and risk explanations, wallet/funding states, entry, monitoring, partial/full close, complete Trade withdrawals through owner payout, receipts, and mobile interaction. Clearly label snapshot rates, historical returns, scenarios, and unavailable estimates. Preserve user instructions through any assistant or planning service.

Backend decisions remain authoritative: the UI cannot submit a blocked plan. Validate actual route configuration and links, including onboarding, rather than guessing URL prefixes. Keep ambiguous submissions pending/unknown until reconciled; retries must not duplicate orders.

**Gate:** required Trade journeys work through the UI at desktop and mobile sizes, including partial/full withdrawal, any venue queue and final owner receipt. Exercise rejected signatures, stale quotes, insufficient balances, partial outcomes, and timeouts. Receipts explain actual fees, fills, residual exposure, and the remaining action. Closing a position alone does not clear the withdrawal gate.

## P4 — Solana managed-account and policy enforcement

**Outcome:** a proven authority boundary for individual managed capital.

Implement the selected account/vault contracts and clearly document owner, keeper, session, pause, and upgrade powers. Prove the applicable asset, route, amount, price/output, expiry, replay, and withdrawal constraints where the design claims on-chain enforcement. Identify checks that remain off-chain; do not present server policy as a program restriction.

Owner withdrawal and recovery behavior must reflect assets that are actually available or still committed. Revocation must stop the intended future authority without falsely implying open positions vanished.

**Gate:** direct program calls in an authorized test environment cannot bypass enforced limits. Test boundary amounts, unauthorized destinations, expired/replayed authorizations, pause, revoke, and owner recovery. Publish the actual trust/upgrade model. The API and UI are not the enforcement proof.

## P5 — Complete Managed journey

**Outcome:** deposit-to-withdrawal management with inspectable lifecycle decisions.

Implement deposit, mandate approval, allocation, keeper operation, monitoring, cost-aware hold/rebalance/exit decisions, withdrawal requests, unwind, return of assets, revocation, and recovery. Keep user accounting separate. An owner action must pause or reconcile automation rather than race it.

Persist keeper state and make retries idempotent. Recover from process restarts, missing data, partial execution, failed actions, and delayed settlement. A profitable strategy may hold or remain idle; trading activity is not a success metric by itself.

**Gate:** a complete authorized test-asset journey works, including restart and failure recovery. Withdrawal status distinguishes request, queued/unwinding, available, submitted, and confirmed states as applicable. The owner can understand and exercise the documented recovery path.

## P6 — Hyperliquid route parity

**Outcome:** complete terminal behavior for a separately qualified route.

Verify current APIs, reachable supported environments, assets, order minimums, wallet/agent permissions, margin modes, fee/funding units, confirmation semantics, and recovery before integration. Preserve venue-specific facts rather than forcing Solana authority assumptions onto Hyperliquid.

Implement the specification's route operations, including entry, monitoring, partial/full exit, reconciliation, and incident handling. Qualify Managed capabilities separately before advertising them. Model any Solana/Hyperliquid leg sequence as separate actions with intermediate exposure; do not promise cross-chain atomicity. Bridges are dependencies to prove, not assumed plumbing.

**Gate:** supported parity behaviors have actual environment-specific evidence. Restricted network access, unavailable test assets, or missing signing permissions remain explicit blockers. Do not switch environments or use fabricated execution to make this phase appear complete.

## P7 — Integrated product and release evidence

**Outcome:** both product modes are understandable, validated, and reviewable together.

Check shared account state, route availability, navigation, mobile layouts, accessibility, accounting consistency, user overrides, and recovery explanations. Run targeted failure tests across the integrated journeys and validate the user problem with consenting customers. Record observed behavior and feedback, not assumed demand.

Prepare reproducible setup, supported-capability tables, operational/recovery instructions, known limitations, dependency provenance, and a release evidence index. Make replay demonstrations visibly distinct from confirmed execution.

**Gate:** each required behavior has current evidence and each unsupported behavior is visibly unavailable. An unsupported required route remains incomplete; hiding or disabling it does not satisfy its requirement without an explicitly accepted scope change. Summarize passed, failed, skipped, and unverified checks against ACCEPTANCE_MAP. Public real-fund release is a separate authorization decision with a concrete deployment and authority plan; completing P7 does not grant it.

## Resume, diagnosis, and handoff

Keep `docs/STATUS.md` short: active phase/task, module owner, verified environment, last passing behavior, current blocker, next action, and relevant file/test references. Record architectural changes in `docs/DECISIONS.md` and proof in `docs/EVIDENCE.md`.

On failure, capture one useful trace, form one hypothesis, change the smallest relevant surface, and rerun the relevant check. After two unchanged failures, stop repeating that attempt; obtain new evidence or record the concrete blocker. Do not respond with unrelated upgrades, broad refactors, repeated full scans, or weakened assertions.

Use `docs/AXIOM_LESSONS.md` as a historical report, not a fresh audit of VIDA. Its lesson is to prove the complete decision-to-execution path and supported environment honestly. At phase completion, state what works, the proof, material limits, and the next authorized step without asking again for permission already granted.
