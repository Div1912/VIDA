# VIDA evidence register

**No application gate has passed yet.** Package validation checks document structure only. They are not wallet, trading, custody or economic tests.

## Gate record template

Create one record for each material claim; reference its ID from phase completion and STATUS.

- ID and phase:
- Claim under test:
- Environment/network and asset/account mode:
- Code revision or diff identity; pinned SDK/program/API:
- User entry point and full path:
- Setup fixtures and any mocks (explicit):
- Exact command/test:
- Relevant test count; passed/failed/skipped:
- Expected result:
- Observed result:
- Transaction/order/fill evidence, where applicable:
- Before/after balances, exposure, authority or payout:
- Raw artifact/log path (no secrets):
- What this does NOT prove:
- Reviewer conclusion and unresolved limitation:

## End-to-end integrity

Normal user input must reach planning, eligibility/policy, approval, signing, submission and reconciliation through the actual application. Inserting an approved decision into storage can be an executor unit/integration fixture, but cannot establish the full product path.

A wallet test must distinguish user approval from an actual signature, actual submission and confirmed outcome. A 200 response with blocked business status is blocked, not submitted. Zero tests or only skipped relevant tests cannot satisfy a gate.

Simulation and fixture evidence remain useful when labeled. They cannot be promoted to network execution or production readiness. A blocked test environment remains a blocker; do not remove the constraint to obtain a success screenshot.

## Future records

None yet. Append concise records after actual work. Keep detailed logs in the referenced test/artifact locations rather than loading them into every agent conversation.

