# VIDA prompts for Antigravity

Paste the startup prompt once, then the prompt for the phase you authorize. These prompts preserve VIDA's full Trade + Managed scope. They do not authorize real-fund transactions or public deployment. The canonical phase gates are in `docs/BUILD_PHASES.md`; `AGENTS.md` governs every phase.

## Startup

```text
Work on VIDA using this package as the specification.

Read AGENTS.md and docs/STATUS.md. Use VIDA_PRODUCT.md,
docs/DOMAIN_AND_EXECUTION.md and docs/BUILD_PHASES.md for the relevant
scope. Read docs/AXIOM_LESSONS.md once as historical lessons, not a fresh
repository audit. Follow docs/ANTIGRAVITY_SETUP.md and verify instruction
loading; do not create a duplicate GEMINI.md instruction set.

Preserve existing work. Inspect the baseline once and record the useful
map and commands. Later tasks should use STATUS, relevant diffs, and
targeted file reads. Do not rescan or reread the full project by default.

Keep full Trade and Managed scope. Individual managed accounts are the
baseline. Hyperliquid parity is a separately qualified route. Do not
replace the product with a small unrelated MVP or assume all venues
have the same permissions, margin rules, or test environments.

Work only within the authorized phase. Assign one writer per module and
one active write task per owner; parallelize only independent,
nonoverlapping work with agreed contracts.
Continue routine authorized implementation without repeatedly asking
permission. Stop for a concrete missing decision, access, incompatible
contract, or authorization, and explain precisely what is blocked.

Use current primary documentation and installed package exports/types.
Distinguish documented, implemented, runtime-verified, and replay proof.
Never fabricate an API, trade, signature, fill, receipt, or test result.
Real funds and public deployment require separate explicit authorization.

Begin P0. Update STATUS, DECISIONS, CAPABILITY_MATRIX and EVIDENCE as
appropriate. End with verified outcomes, material limits and next steps.
```

## P0 — Prove the foundation

```text
Complete P0 in docs/BUILD_PHASES.md.
Preserve the existing wallet, lockfile and baseline before changes.
Verify one compatible minimal dependency set from actual published
metadata, exports/types and primary docs; install only this phase's needs.
Never copy an old Axiom SDK version into VIDA. Use a narrow justified
override only if required; do not run audit fix --force.

Prove the selected route's environment, endpoint reachability, test-asset
availability, read path and next transaction-construction capability.
Record exact versions, commands, source links, capabilities and blockers.
Do not describe a package install or documentation example as a working
trading integration. Finish the P0 gate before claiming it complete.
```

## P1 — Make state and accounting authoritative

```text
Complete P1 using docs/DOMAIN_AND_EXECUTION.md as the contract.
Implement intent, risk/decision, plan, quote, authorization, per-leg state,
transaction/order state and reconciliation before adding product breadth.
Keep venue-specific units and margin rules explicit.

Prove accounting with deterministic replay: funding, basis, every known
cost, collateral, partial fills, negative funding and incomplete hedges.
Verify user constraints reach the decision input. A blocked or abstaining
decision must remain blocked through the normal application path.
Do not insert an approved DB record to claim planner-to-executor success.
Record actual test discovery/counts and the limits of replay evidence.
```

## P2 — Prove a real supported Trade journey

```text
Complete P2 using only the P0-qualified authorized test environment.
Connect the normal user intent and decision path to quote, wallet signing,
submission, confirmation, position reconciliation and an actual close.
Exercise the strategy's intended legs; do not substitute simulated perp
balances for an unsupported venue.

A wallet prompt is not a signature. Submission is not confirmation.
A direct executor call is not the complete journey. Preserve the evidence
for each transition and the final balances/positions.
If a required test environment or permission is unavailable, report that
exact blocker, continue independent authorized work, and do not silently
switch to mainnet or mark P2 complete with fixtures.
```

## P3 — Finish the Trade product

```text
Complete P3 and the Trade acceptance criteria in VIDA_PRODUCT.md.
Build discovery, amount-aware planning, wallet/funding states, entry,
monitoring, partial/full close, complete Trade withdrawals through final
owner payout, receipts and mobile UX on the proven path.
Separate current funding snapshots, historical net returns and scenarios.

Use the backend decision as authority: blocked means no executable submit.
Preserve user instructions through any intelligence/planning request.
Inspect the actual router before adding onboarding and app links.
Exercise wallet rejection, insufficient funds, stale quotes, partial fills
and uncertain submission. Retries must not create duplicate orders.
Verify behavior through the UI; do not replace it with source searches or
HTTP smoke checks. Exercise any venue withdrawal queue and confirm the
owner receives the intended payout; a closed position is not a withdrawal.
Update the evidence and remaining capability gaps.
```

## P4 — Prove managed authority

```text
Complete P4 for the individual managed-account baseline.
Implement the specified owner, policy, keeper/session and upgrade model.
Prove all claimed on-chain limits with direct authorized test-program
calls, including attempts to bypass the UI/server checks.

Cover asset/route/amount/output/expiry limits where applicable, replay,
unauthorized destinations, pause, revoke and owner recovery. State which
controls remain off-chain and why. Revocation does not erase positions.
Do not claim a trade-only key cannot lose money or that a displayed
slippage limit is enforced by the program without proving it.
Record the precise authority model and meaningful negative test results.
```

## P5 — Finish the Managed lifecycle

```text
Complete P5 and the Managed acceptance criteria in VIDA_PRODUCT.md.
Connect deposit, mandate authorization, allocation, keeper operation,
monitoring, withdrawal request, unwind, return and recovery end to end.
Keep per-user accounting distinct and reconcile owner actions with
automation. Do not introduce a pooled vault without the required decision.

Prove keeper restart recovery and idempotent retries. Exercise partial
execution, stale/missing data and delayed settlement. Use cost-aware
hold/rebalance/exit logic; an idle or hold decision can be correct.
Show each withdrawal's real state rather than marking a request paid.
Complete the journey with authorized test assets and document the owner
recovery route. Do not infer real-fund authorization from this task.
```

## P6 — Add qualified Hyperliquid parity

```text
Complete P6 with explicit venue differences.
First verify current APIs, supported reachable environments, test assets,
wallet/agent authority, margin modes, funding/fee units, order limits,
confirmation and recovery. Use exact installed APIs, not remembered ones.

Implement full specified terminal parity and qualify Managed capabilities
separately before exposing them. Preserve account/venue semantics and
reconcile actual positions. Represent any cross-chain workflow as separate
actions with intermediate exposure and a recovery path, not atomicity.
Prove bridges or leave them unavailable. Network restrictions or absent
test capabilities are blockers, not reasons to fake completion or change
to an unauthorized environment. Record route-specific evidence.
```

## P7 — Validate the integrated product

```text
Complete P7 for both product modes and every supported route.
Verify shared state, actual navigation, mobile/accessibility behavior,
accounting, user overrides and recovery. Run targeted failure checks that
resolve remaining material risks; report discovered, passed, failed and
skipped counts. Do not treat zero tests or HTTP 200 as product completion.

Gather customer validation only through authorized interactions; record
observations rather than assumed demand. Prepare setup, capability limits,
operating/recovery instructions, source/dependency provenance and a
release evidence index. Label replay demos visibly.
Prepare a concrete deployment/authority plan for review. Do not publish
or operate with real funds unless separately and explicitly authorized.
```

## Resume after a new chat or interruption

```text
Resume VIDA from AGENTS.md and docs/STATUS.md. Do not restart discovery.
Identify the authorized phase, active module owner, last verified behavior,
current diff, blocker and next action. Read only the relevant contract and
evidence sections, then inspect the named files. Recheck a baseline only
when the environment or relevant code changed. Continue authorized work.
```

## Diagnose a failure without a reasoning loop

```text
Capture the exact failing behavior and one useful trace. State one
testable hypothesis, make the smallest relevant change and rerun the
targeted behavioral check. After two unchanged failures, obtain new
evidence or name the concrete blocker instead of repeating the attempt.
Do not broaden into dependency upgrades, unrelated refactors or weaker
assertions. Preserve passing behavior and record what remains unverified.
```

## Finish a phase and leave a usable handoff

```text
Evaluate every gate of the authorized phase against actual evidence.
Update STATUS with the phase, last passing behavior, blocker, next action
and exact relevant files/tests. Put decisions and detailed proof in their
own canonical files. State what changed, what worked, the environment,
actual checks/counts and material limitations. If blocked, say which
capability is missing and what concrete decision/input would unblock it.
Do not call an incomplete phase complete or ask again for already-granted
permission. Advance only if the next phase is already authorized.
```
