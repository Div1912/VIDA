# VIDA — final product specification

**Baseline:** 1.0, 7 December 2026. **Product name:** VIDA. **Status:** implementation specification, not an implemented or production-ready application.

This is the canonical product definition for the initial VIDA platform. It incorporates the user's confirmed direction: retain the useful Kimia-like funding workflow, enhance the complete product, and support both a trader terminal and managed deposits. Build phases are dependency gates, not a deadline-driven reduction of the product.

## 1. Product promise

**VIDA lets users operate hedged funding positions directly or delegate their management under an explicit mandate, while seeing complete net results, actual exposure and a clear path to withdrawal.**

The initial strategy is spot-long/perpetual-short carry on the same economic underlying. It seeks funding income with reduced directional exposure. Funding, basis, collateral, venue and execution risks remain. VIDA does not promise fixed returns, capital protection or guaranteed liquidation prevention.

The primary user is a crypto-literate funding participant who wants direct control or bounded delegation. Trade and Managed are two control experiences for this purpose. General speculation, prediction markets and a universal yield marketplace are outside this baseline.

## 2. Two modes

### Trade

The user selects the asset, eligible route, capital and permitted interventions. The application supports manual execution and explicit assisted/delegated actions according to the connected account's real capabilities.

Journey: connect/fund → discover → compare a size-specific plan → review authority and costs → approve/sign → execute → reconcile → manage → close → withdraw.

### Managed

The user selects a defined mandate, deposits into a dedicated strategy account/policy vault, authorizes management and receives transparent results and withdrawal status. A keeper performs permitted actions without asking for a signature on every ordinary trade.

Journey: review mandate → create/fund assigned account → authorize → allocate/open → monitor/manage → request withdrawal → reserve/unwind → settle → pay beneficiary.

**Ownership baseline:** separate user managed accounts, not a common pool. There is no pooled share token in the baseline. Shared trading infrastructure does not mean shared investor balances.

### Shared engine

Market/account normalization, quote/cost estimation, planning, policy evaluation, execution coordination, accounting, monitoring and recovery are shared. Signing authority, owner override, deposits and withdrawals remain account-controller responsibilities.

## 3. Product scope and requirement IDs

| ID | Required capability | User outcome |
| --- | --- | --- |
| FR01 | Account onboarding and ownership display | User knows which wallet/account holds funds and who can act |
| FR02 | Deposits and available-balance tracking | Funding reaches the correct supported account and pending states are visible |
| FR03 | Market and route discovery | User sees eligible assets, venues, funding, liquidity and data freshness |
| FR04 | Size-specific net-carry planning | User sees costs, quantities, capital allocation and scenario assumptions before action |
| FR05 | Paired entry | Actual spot/perp execution is coordinated and remaining exposure is known |
| FR06 | Pair and portfolio monitoring | Funding, net result, margin and exposure are distinct and attributable |
| FR07 | Manual and policy-controlled management | Permitted adjustments follow the selected mandate |
| FR08 | Full/partial exits | User can reduce or close the intended amount with a reconciled result |
| FR09 | Complete withdrawals | Requested money is tracked through settlement/queue to beneficiary payout |
| FR10 | Permission controls and owner recovery | User can inspect, expire/revoke and recover through documented routes |
| FR11 | Managed-account creation and capital operations | A real separate account is funded and operated for its beneficiary |
| FR12 | Managed allocation and continuing operation | Authorized strategies can deploy, adjust, remain idle or unwind |
| FR13 | Activity, receipts and exports | Intent, authority, fills, costs and outcomes can be traced |
| FR14 | Responsive core UX | Mobile supports status, approvals, close, withdrawal and permission recovery |
| FR15 | Hyperliquid route parity | Qualified Kimia-like routes work with correct mode, authority and recovery semantics |
| FR16 | Operational visibility | Unsupported, stale, blocked, paused and recovery states are actionable |

Privacy-respecting share cards are a secondary UX feature. Public leaderboards, referral payments and reward points are not required to establish the core product. Do not represent funding receipts as complete profit or promise rewards that have no defined mechanism.

## 4. What VIDA retains and enhances

Kimia currently documents discovery, sizing, actual-fill matching, pair monitoring and closing. Its current short venue is Hyperliquid; a separate older documentation set describes a six-program Solana architecture. These are not one verified shipped feature set. [S01-S05]

VIDA preserves the complete user journey and adds three connected improvements:

1. **Decision quality:** compare executable routes using capital, horizon, costs, liquidity and explicit funding/basis scenarios.
2. **Controlled management:** manage quantity mismatches, collateral and allocation under a versioned mandate with truthful enforcement boundaries.
3. **Lifecycle accountability:** reconcile actual results and handle incomplete execution, permissions and withdrawal through to their final state.

Automation and structured yield already exist in the market. Differentiation must be demonstrated through customer value and execution, not claims of being first. Neutral and Exponent provide relevant competitive references. [S06, S07]

No Kimia implementation repository/license has been verified for reuse. Write VIDA independently and disclose reused infrastructure accurately. Kimia's public documentation repository is product documentation, not a verified starter application. [S08]

## 5. Screens and essential behavior

| Surface | Required content / action |
| --- | --- |
| Markets | Eligible routes, current funding with cadence, historical observations, basis, capacity and freshness |
| Trade plan | Exact proposed quantities, spot/margin/reserve allocation, fees, scenario result, policy and expiry |
| Positions | Both legs, open orders, residual exposure, margin state, funding, actual net result and permitted actions |
| Managed mandates | Eligible assets/venues, limits, fees, capacity, idle-capital behavior, withdrawal terms and operator powers |
| Managed account | Allocation, idle capital, management activity, performance, authority health and withdrawal controls |
| Activity | Linked intent, order/transaction, fills, status, costs, failure and recovery |
| Wallet/withdrawals | Correct destination account, available versus reserved funds, queue state and final payout |
| Permissions | Owner, delegate, enforcement layer, expiry, revocation and direct recovery route |

All user messages and selected context affecting a plan must propagate into the plan request and resulting policy. An optional natural-language helper cannot bypass the structured approval contract.

Never show success from an HTTP status alone. See DOMAIN_AND_EXECUTION for the canonical action-state-to-UI mapping. Do not render fabricated APYs, simulated transactions or seeded balances as live data.

## 6. Strategy and economic rules

### Capital and performance

Count each owned asset once. Separate spot, independent cash collateral and operating reserve when they are distinct balances. If spot itself supports collateral, its collateral value is not another asset. Derivative notional is exposure, not NAV.

Complete net result includes funding, spot/perp price effects and authorized income, minus trading, financing, transfer, network and platform costs. Deposits, withdrawals and internal transfers are not strategy income. Funding already reflected in venue equity cannot be added again as a receivable.

Current rate, historical return and future scenario are different fields. Every annualization states its underlying interval and denominator; do not imply compounding the system does not perform. Historical coverage gaps are explicit.

### Decisions

Compare continuing, reducing, rotating, exiting and holding cash using incremental forward economics. Already-paid fees belong in performance reporting, not as a justification to keep a bad position. Apply a defined persistence/cost hurdle before routine rotation. Hard permission, margin or exposure conditions can override a return comparison.

Negative funding does not automatically authorize reversing into a spot-short strategy. Borrowing, recall and financing need a separate approved model.

### Separate controllers

- Hedge controller: quantity mismatches and contingent exposure from orders.
- Margin controller: collateral in the actual margin domain and available authorized reserve.
- Allocation controller: permitted deployment, concentration and forward net economics.
- Withdrawal controller: reservations, unwind, settlement and payout.

Equal linear spot/short quantities do not need quantity rebalancing merely because price moved. Matched quantities do not prove adequate margin. Venue account modes determine collateral treatment. [S09]

### Numeric limits

Do not invent production defaults for leverage, concentration, drawdown triggers, stale-data windows or slippage. P0/P1 must define units and validation; P4/P5 must demonstrate supported values and stress behavior. Test fixtures may use labeled values. Required unset production limits block the associated action.

## 7. Custody and authority

### Solana Trade

Use the actual owner wallet and/or explicitly delegated venue authority. Trading delegation is not permission to take new collateral from an external wallet. Preserve direct owner paths and reconcile external activity.

### Solana Managed

Candidate architecture: one beneficiary-specific policy vault with its own token balances and venue trader authority. A keeper invokes permitted program actions; the beneficiary controls mandate changes and the defined recovery/withdrawal path. Funds are held in program/venue accounts with explicit upgrade trust.

Phoenix documents program-derived authority onboarding and relevant integration primitives. Full ownership, funding, CPI, enforcement and withdrawal remain proof gates. [S10, S11]

### Hyperliquid

Use an explicitly authorized native account/agent model. Native exchange permissions, service checks and any Solana controls are different enforcement layers. Detect supported account mode before reading balances. A Solana PDA does not automatically control a Hyperliquid account or constrain its agent.

Current Hyperliquid API permits eligible same-account internal asset movement by agents; distinguish it from external transfers. Trade authority can still cause trading losses. [S12]

### Managed-to-manual transition

Pause conflicting controllers, resolve pending actions, capture authoritative state and switch authority deliberately. Revocation does not close existing positions. Do not run manual and managed engines concurrently against stale assumptions.

## 8. Execution and recovery contract

Persist intended actions before submission, including account identity/version, policy version, quantities, price limits, expiry and order/transaction IDs. Unknown outcome requires reconciliation before replacement. Duplicate delivery must not duplicate money or exposure.

Maintain independent strategy, action, data, authority and withdrawal states. An open position can coexist with stale data or an expired agent.

For same-Solana-transaction execution, prove the actual final-state invariant. A partial fill or no-op may return success; batching two instructions does not prove a matched pair. Failure fees may still be charged. [S13]

Across chains, record independent commits and compensating actions. Monitored exposure/duration thresholds trigger action but do not guarantee execution during an outage or cap dollar losses through price gaps.

When information is inadequate, disable unsupported new exposure and expose the actual recovery options. Do not silently assume a missing balance is zero, an unknown transaction failed, or reduce-only always reduces total portfolio risk.

## 9. Withdrawal contract

Trade closure, venue settlement, withdrawable balance and beneficiary payout are separate milestones. The user sees where funds are and what is pending.

Partial withdrawal must reserve the requested amount and avoid double spending while maintaining/reducing remaining exposure according to policy. Full withdrawal must account for residual positions, open orders, costs, dust and venue constraints.

Phoenix documents a global withdrawal budget and queued USDC behavior. The actual adapter must handle processing and dropped requests. VIDA cannot promise unconditional immediate withdrawal on that path. [S14]

Every payout needs an authoritative transfer reference and recipient verification. An operator service being offline must not erase the owner's documented recovery path.

## 10. Technical boundaries

Use a versioned domain contract plus explicit venue adapters. Initial candidate Solana stack: Jupiter spot + Phoenix perp. Prefer qualifying SOL/USDC first if current venue and test-environment evidence supports it; asset identity and eligibility come from canonical metadata, not ticker matching.

Hyperliquid parity follows qualification of its actual markets, environment, signing and modes. Additional venues can be evaluated through the same capability contract. No SDK version or mainnet availability is assumed in this specification.

P0 chooses and records one coherent application/runtime/signing stack. A TypeScript application and domain layer with a separately tested Solana program is the baseline proposal, not proof that specific package versions interoperate. Avoid premature microservices or multiple competing wallet/client stacks.

Existing wallet adapters and confirmed working dependencies take precedence over aesthetic rewrites if this package is applied to an existing repository.

## 11. Required quality and evidence

| ID | Requirement |
| --- | --- |
| NFR01 | Exact numerical units and deterministic calculations |
| NFR02 | Idempotent intents, ingestion and retries with an authoritative reconciliation path |
| NFR03 | Explicit permissions and rejection tests for claimed enforcement |
| NFR04 | Runtime data freshness, sequence-gap recovery and mode-aware balances |
| NFR05 | Accurate state-to-UI rendering, including blocked and unknown outcomes |
| NFR06 | No secrets or valuable wallet keys in logs, prompts, tests or source |
| NFR07 | Usable mobile action/recovery flows and meaningful accessibility checks |
| NFR08 | Evidence-linked completion with nonzero relevant behavior tests |
| NFR09 | Environment-specific claims; no promotion of mocks to integration |
| NFR10 | Owner-visible withdrawal and incident state |

A normal flow must connect user intent through planner/policy, approval, wallet or delegated signing, submission and reconciliation. Test fixtures that bypass a stage prove only the downstream scope. See AXIOM_LESSONS.

Each reported capability needs an environment and code revision. Lint, typecheck and build are valuable checks but not proof of funded strategy behavior.

## 12. Validation and release gates

P0-P7 are defined in BUILD_PHASES. They preserve the complete product while sequencing dependent proofs.

Requirement ownership and evidence are mapped in [ACCEPTANCE_MAP](docs/ACCEPTANCE_MAP.md). A required route that remains blocked keeps its gate incomplete; making it visibly unavailable is truthful behavior, not completion of that requirement. Changing required scope needs a recorded accepted decision.

Customer evidence must separately test Trade's value and Managed's delegation/withdrawal acceptance. Economic evidence must include actual or conservatively bounded execution costs and a simple baseline. Small-account viability can change the minimum deposit or justify a separately specified pool; it does not justify silently changing ownership.

Before production deposits, settle operator and custody responsibilities, supported jurisdictions, numeric mandates, fees, monitoring and incident procedures, independent security review, and explicit live-capital authorization. This package supplies no legal conclusion or production approval.

### Hackathon positioning

The primary fit is trading tools for perpetuals, supported by risk and accounting infrastructure. The event's published judging asks for a real user/problem, a functioning complete demo, a reason to use Solana, and execution quality. [S15] VIDA's focused story is helping funding participants move from a quoted rate to an actual managed, measurable, withdrawable position.

Demonstrate one qualified Solana lifecycle and a meaningful adverse/recovery case, then explain how Trade and Managed share the proven engine. Clearly separate work built for the event from reused components and unimplemented plans. There is no evidence-based guarantee of a top-six placement. Do not add prediction-market functionality merely to chase a sponsor bounty with a different core requirement.

## 13. Extension boundaries

Pooled vaults require a separate share/NAV/redemption design. PT/YT requires defined underlying claims, negative-yield/loss treatment, maturity and liquidity. An own exchange or stablecoin is a separate business and protocol decision. These are potential extensions, not baseline requirements.

No token issuance, points campaign or prediction-market feature is needed to satisfy VIDA's core purpose.

## 14. Definition of done for the initial platform

The relevant requirements above are implemented through the normal application paths; Trade and Managed each complete their supported lifecycle; permissions, rejection/unknown outcomes and withdrawals are demonstrable; accounting reconciles; limitations are visible; and every capability claim links to evidence.

Unproven routes remain visibly unsupported or blocked. A required route that remains unproven keeps the initial platform incomplete unless scope is explicitly changed and recorded. Disabling a required feature cannot satisfy its acceptance gate. A polished UI with simulated execution is a prototype, not a finished trading platform.

## Sources and verification boundary

Public documentation checked on 7 December 2026. The sources establish published behavior/interfaces; they are not runtime tests or security audits of VIDA.

- **S01:** https://docs.kimia.live/
- **S02:** https://docs.kimia.live/getting-started/first-position
- **S03:** https://docs.kimia.live/using-kimia/your-position
- **S04:** https://docs.kimia.live/using-kimia/closing
- **S05:** https://kimia.mintlify.app/architecture
- **S06:** https://docs.neutral.trade/for-capital-allocators/usdc-yield/market-neutral/hyperliquid-funding-arb
- **S07:** https://docs.exponent.finance/developers/choosing-your-sdk
- **S08:** https://github.com/kimia-labs/docs
- **S09:** https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes
- **S10:** https://docs.phoenix.trade/sdk/register
- **S11:** https://docs.phoenix.trade/sdk/on-chain-programs
- **S12:** https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
- **S13:** https://solana.com/developers/docs/core/transactions
- **S14:** https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral
- **S15:** https://hackathons.solana.com/hackathons/perps-and-prediction-markets

