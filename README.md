# VIDA — product and agent build pack

**Version 1.0 · 7 December 2026**

VIDA combines a funding-strategy trading terminal with individually managed strategy accounts. It retains the full discovery-to-withdrawal journey and adds amount-aware net economics, explicit management policies, reconciled execution and recovery.

This package specifies the complete initial product and the process for building it in Antigravity. **It contains no implemented application, installed dependency stack, connected plugin, deployed program or verified trade.** Product decisions are accepted baselines; venue and runtime capabilities remain proof gates.

## Start here

1. Extract the full `VIDA/` folder. Keep `AGENTS.md`, `docs/`, `prompts/` and `.agents/` together.
2. Open `VIDA/` as the Antigravity workspace. For an existing repo, merge into its root and review any filename/instruction conflicts before replacing files.
3. Follow [ANTIGRAVITY_SETUP](docs/ANTIGRAVITY_SETUP.md) to verify instructions and choose optional tools.
4. Paste the **Startup** section from [PHASE_PROMPTS](prompts/PHASE_PROMPTS.md). It starts P0 and requires real evidence before completion.
5. Use the next phase prompt when ready, or explicitly authorize sequential phase execution with the same gates. Do not paste every document into every chat.

Short first message, if the package is already in the workspace:

```text
This is the VIDA project. Follow the Startup section in
prompts/PHASE_PROMPTS.md and begin P0 only. Preserve existing work,
verify AGENTS.md is loaded, and use docs/STATUS.md as the live state.
Complete authorized reversible implementation and validation for P0;
report verified outcomes and exact blockers. Do not redesign the product
or treat this specification as evidence that integrations already work.
```

For a fresh conversation after work has begun, use the **Resume** prompt instead of rerunning Startup. User authorization persists; agents should not repeatedly ask to perform already authorized routine work.

## Package map

| File | Purpose | When to read |
| --- | --- | --- |
| [VIDA_PRODUCT.md](VIDA_PRODUCT.md) | Canonical product, journeys, scope and requirements | Once at onboarding; relevant sections thereafter |
| [AGENTS.md](AGENTS.md) | Short, always-on agent operating contract | Loaded at root |
| [DOMAIN_AND_EXECUTION.md](docs/DOMAIN_AND_EXECUTION.md) | Money, identity, state, authority, execution and withdrawal contracts | Relevant financial/adapter work |
| [BUILD_PHASES.md](docs/BUILD_PHASES.md) | P0–P7 outcomes and evidence gates | Active phase |
| [PHASE_PROMPTS.md](prompts/PHASE_PROMPTS.md) | Startup, phase, resume, diagnosis and completion prompts | Selected task |
| [ACCEPTANCE_MAP.md](docs/ACCEPTANCE_MAP.md) | Every FR/NFR mapped to proof and phase | Implementing/reviewing a requirement |
| [DECISIONS.md](docs/DECISIONS.md) | Accepted decisions and explicit unresolved gates | Affected decision only |
| [CAPABILITY_MATRIX.md](docs/CAPABILITY_MATRIX.md) | Exact supported environments and dependency evidence | Selecting/changing an integration |
| [STATUS.md](docs/STATUS.md) | Compact current state and next action | Every resumed task |
| [EVIDENCE.md](docs/EVIDENCE.md) | Gate record template and actual proof register | After meaningful verification |
| [AXIOM_LESSONS.md](docs/AXIOM_LESSONS.md) | Historical failure-to-control mapping | Once at P0; relevant recurrence |
| [ANTIGRAVITY_SETUP.md](docs/ANTIGRAVITY_SETUP.md) | Verified setup references and optional MCP templates | Initial setup or tool changes |
| [REVIEW.md](docs/REVIEW.md) | Checks performed on this documentation package | Before beginning implementation |
| [Financial rule](.agents/rules/financial-changes.md) | Conditional pointer to relevant domain contracts | Discovered by Antigravity |

## Phase sequence

| Phase | Required outcome |
| --- | --- |
| P0 | Verify workspace, capabilities, environment and dependency foundation |
| P1 | Establish authoritative accounting, state and decision contracts |
| P2 | Prove one genuine authorized Solana Trade lifecycle |
| P3 | Complete the Trade experience |
| P4 | Prove managed-account authority and policy enforcement |
| P5 | Complete Managed deposit, operation, withdrawal and recovery |
| P6 | Prove separately qualified Hyperliquid Trade parity |
| P7 | Validate integrated behavior, users and release evidence |

These phases preserve the full product. A blocked dependency does not make its phase pass. Independent authorized work can continue while the blocker remains visible.

## What is settled; what still needs evidence

Settled: name VIDA, Trade + Managed, individual ownership, shared engine with separate account controllers, complete lifecycle, truthful economics/status, bounded agent workflow. Solana is central; Jupiter/Phoenix are candidate integrations. Hyperliquid has a separate qualification phase.

Unresolved: the actual executable environment, exact compatible SDK/runtime, venue/account access, production numeric mandate values, fee/minimum-account economics and production operating model. Agents resolve technical details through documented proofs and record decisions. They must not invent these facts to fill a checklist.

Real funds, public managed deposits, paid services and production deployment require separate explicit authorization. No hackathon ranking or return is promised.
