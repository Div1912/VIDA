# Axiom lessons applied to VIDA

This file records safeguards derived from the prior conversation's Axiom review. The historical findings below were reported in that review; Axiom's repository has not been freshly inspected for this package. They are not claims about its current checkout.

## Failure-to-control mapping

| Prior reported issue | VIDA rule | Required acceptance evidence |
| --- | --- | --- |
| An ineligible/abstaining planner was bypassed by directly inserting an approved DB decision | Do not claim end-to-end coverage from an executor fixture | User input follows the normal planner, policy, approval, signing, submission and reconciliation path; ineligible input stays rejected |
| UI approval did not invoke wallet signing | Approval, signing and submission are separate states | Actual signature request, acceptance/rejection behavior, and resulting transaction serialization/submission evidence |
| UI could say approved/submitted while backend returned submitted:false and blocked | Render business status, not HTTP success | A successful HTTP response containing blocked produces blocked UI and no fake receipt |
| Selected-objective chat path omitted the user's message | Validate input propagation across every layer | Request/decision test proves the explicit instruction and selected context both reach the intended planner; no secret text logged |
| Recovery linked /onboarding instead of /app/onboarding | Test actual navigation routes | Browser behavior through documented recovery and return paths; no source-text-only proof |
| Testnet restrictions and mainnet safety restrictions left the advertised cross-chain path unusable | Qualify the environment before committing to a route | A complete permitted environment path or an explicit blocker; never silently change network or remove restrictions |
| npm test found zero tests; smoke test missing; CI was lint/typecheck/build only | Test discovery and behavior are part of the gate | Nonzero relevant executed tests; skipped tests disclosed; compile/lint categorized separately |
| Completion language exceeded demonstrated behavior | Claims must reference evidence and scope | Gate record distinguishes mock, local program, deployed test and authorized live evidence |
| Dependency/wallet compatibility required careful coordination | One dependency owner and narrow changes | Exact versions/peers, minimal integration proof, wallet signing and serialization checks after changes |

## The SDK lesson

The user's earlier Axiom request explicitly called for verifying published SDK 2.91.0 and its Agent Kit compatibility before installation, using a narrowly scoped npm override, preserving wallet integration, and verifying the resulting dependency graph and wallet/execution behavior. It also excluded forceful audit fixes and untested compatibility claims.

That version was an Axiom-specific instruction. It is NOT a VIDA dependency selection. VIDA must discover and prove its own current compatible stack.

## Process lessons

- Preserve one authoritative project state and a stable decision register.
- Keep phase tasks bounded; do not reanalyze the full repository at every restart.
- Give parallel agents fixed contracts and non-overlapping edits.
- Record what passed and what remains blocked before context compaction.
- Verify behavior through the user's path, including adverse states.
- Do not confuse AI-generated implementation volume with a complete product.

## How agents use this file

Read once during P0 and when a failure resembles one of these cases. The always-on AGENTS.md carries the essential rules; do not paste this whole file into every prompt. Revisit the specific row when changing tests, wallet handling, planner propagation, navigation or network configuration.

