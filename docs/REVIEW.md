# VIDA — specification review

**Reviewed:** 7 December 2026. **Scope:** the version 1.0 documentation and agent handoff package. This is a design/document review, not an application audit, compatibility test, deployed-program review or economic validation.

## Result

The package provides a consistent build baseline for VIDA's Trade and individual-account Managed products. It has one canonical product specification, one root agent contract, stable decisions, P0–P7 gates, and a requirement-to-evidence map. All application implementation and integration gates remain unstarted.

Independent review covered the product/domain/phase contracts and then the Antigravity setup/README. Material findings were repaired before packaging. The final structural pass checks paths, document fences, configuration-template syntax, phase coverage, requirement coverage and instruction format.

## Findings resolved

| Finding | Repair |
| --- | --- |
| P0's short gate could be satisfied by a mainnet read plus a compiling builder | Require an exact permitted test environment, funding/signing, both strategy legs and close/withdraw mechanisms; otherwise keep the affected gate blocked |
| P3 enumerated closing but inherited withdrawal only indirectly | Explicit Trade withdrawal through venue settlement/queue to final owner receipt in phase, prompt and acceptance map |
| Documented Phoenix primitives could be misread as proved VIDA custody | Separate C05 documented CPI primitives from C17 unverified VIDA managed custody |
| An unsupported required route could be hidden and the platform still called complete | Product, P7 and acceptance map now keep the requirement incomplete unless scope is explicitly changed |
| Capability labels included undefined variations | Standardize the initial matrix's qualification labels |
| API/operation state did not provide a sufficiently explicit UI projection | Add decision states and observable UI meanings for blocked, unsigned, submitted, reconciling, partial, unknown and payout stages |
| Position-cost attribution needed a durable decision | Register moving weighted-average attribution in D21, with reconciled equity authoritative and venue/tax distinctions preserved |

## Structural checks

- Every product requirement FR01–FR16 and NFR01–NFR10 has one entry in ACCEPTANCE_MAP; all are initially NOT STARTED.
- P0–P7 appear in the same order in the canonical phase guide and phase prompts.
- Local Markdown links resolve within the package, including the conditional rule.
- Markdown fences are balanced. Four illustrative MCP JSON blocks parse and use Google's current transport keys.
- The root AGENTS.md is plain Markdown. The conditional financial rule has the documented trigger/description frontmatter.
- STATUS remains below its 450-word target; root AGENTS stays compact and no duplicate GEMINI.md is supplied.
- No active MCP configuration, application dependencies, credentials or auto-install script ships with the package.
- The final ZIP's contents and integrity are checked against the document directory.

## Evidence limits retained

Published documentation establishes candidate behavior, not runtime compatibility or a supported test environment. The current Kimia documentation and older architecture are treated as different evidence sets; no private implementation or license is presumed available.

The historical Axiom findings are attributed to the earlier conversation's review. Its repository was not freshly audited here, and its SDK version is not a VIDA dependency pin.

Managed ownership is individual. The program/venue/service authority boundary remains explicit. No same-chain atomicity claim is accepted without the actual final-state invariant, and no cross-chain rollback is promised. Hedge and margin interventions are separate. Unknown outcomes, outstanding withdrawals and incomplete valuations remain visible rather than being converted to success or zero.

The proposed Antigravity integrations were checked against publisher documentation. They have not been installed, authenticated or tested on the user's computer. Configuration examples with paths/versions require actual setup verification.

## Remaining gates for the implementation agent

Use [STATUS](STATUS.md) for the next task, [CAPABILITY_MATRIX](CAPABILITY_MATRIX.md) for unresolved technical facts, [DECISIONS](DECISIONS.md) for accepted/unresolved choices and [EVIDENCE](EVIDENCE.md) for actual proof.

P0 must qualify the environment and dependency stack before route-dependent implementation is treated as established. Production limits, fees, minimum viable account size, customer demand and the live operating model still require evidence/decisions. These are named gates, not assumptions an agent may fill with invented values.

A specification can prevent ambiguous implementation choices and make false completion harder. It cannot guarantee defect-free software, profitable strategies, production security or hackathon placement.
