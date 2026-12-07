# VIDA — Domain and execution contracts

**Status:** normative build specification, 7 December 2026. This repository contains planning documents; P0 is unstarted. No runtime, SDK combination, program authority, or execution path is verified. “Must” defines required behavior, not an implemented capability. Read this with [VIDA_PRODUCT.md](../VIDA_PRODUCT.md), [CAPABILITY_MATRIX.md](CAPABILITY_MATRIX.md), [DECISIONS.md](DECISIONS.md), and [BUILD_PHASES.md](BUILD_PHASES.md).

## 1. Ownership, modes, and capability gates

VIDA retains the complete discover → plan → fund → open → manage → close → withdraw journey in **Trade and Managed**. Product mode does not determine custody.

| Contract | Required meaning |
| --- | --- |
| `productMode` | `TRADE` means user-selected strategies; `MANAGED` means allocation and management under an authorized mandate. |
| `controlMode` | `MANUAL`, `SUGGEST`, or `DELEGATED`; suggestions cannot sign. Managed execution requires effective delegated authority. |
| `ownershipMode` | Baseline `INDIVIDUAL`: one beneficial owner, attributed balances and liabilities, no cross-user collateral or loss allocation. No share issuance. |
| `custodyMode` | Explicit verified arrangement, such as owner-controlled venue account or owner-specific program vault; record signers, recovery, and upgrade powers. |
| `venueAccountMode` | Exact venue-defined mode and collateral configuration. Unsupported modes cannot inherit another mode’s accounting. |

One account has one mutation coordinator. Changing Trade/Managed or control mode requires reconciling pending actions, a fresh account snapshot, and new authority where needed. It cannot create competing controllers. Pooled ownership, PT/YT, an exchange, and a stablecoin require separate accepted specifications.

Each adapter capability is keyed by network, deployment/API, instrument, account mode, and authority type. Record read, quote, open, cancel, partial/full close, margin movement, withdrawal, history, delegation, and composition support independently. Use the exact qualification labels in CAPABILITY_MATRIX; published documentation cannot establish `EXECUTED_TEST` or `EXECUTED_LIVE`. Require reproducible evidence in [EVIDENCE.md](EVIDENCE.md). Missing configuration returns `CAPABILITY_UNPROVEN` or `UNSUPPORTED`, never fabricated success. No SDK version, leverage, slippage, freshness, margin, or retry default is supplied here.

## 2. Canonical records and numerical conventions

Every persisted financial record has an immutable identifier, schema version, source, observation/event time, ingestion time, and evidence reference. Account snapshots also carry a monotonic local revision and source finality/sequence information. All mutation requests bind to an account revision and policy version.

| Record | Minimum substantive fields |
| --- | --- |
| `Account` / `VenueAccount` | Owner, modes above, chain/account addresses, signer references, balances covered, capabilities, authority state. |
| `Asset` / `Instrument` | Chain/network, canonical mint/address, decimals, underlying mapping, contract multiplier, settlement asset, lot/tick rules. Ticker is display-only. |
| `StrategyPolicy` / `AllocationPlan` | Version, authority, limits, expiry, observations, amounts, costs, sequencing, recovery options, postconditions. |
| `PairPosition` | Attributed fills, actual inventories, derivative exposure, active/potential orders, margin location, lifecycle. |
| `OrderIntent` / `Fill` | Stable intent/order IDs, requested and cumulative quantities, price, fee asset/amount, raw venue status, finality. |
| `LedgerEvent` / `ValuationSnapshot` | Economic event identity, accounting boundary, balanced asset/liability movements, category, valuation method and completeness. |
| `Operation` / `WithdrawalRequest` | Idempotency identity, steps, reservations, permissions, results, destination, outstanding obligations. |

Token amounts use signed integer atomic units serialized as strings, with an explicit asset identity and decimals. Quantities, prices, rates, and multipliers use exact decimal or rational arithmetic; binary floating-point is prohibited for financial decisions. Distinguish base quantity, quote amount, contract count, notional, collateral, and account equity. Conversion helpers declare rounding direction. Purchases/sales respect lot increments; spending bounds and required collateral round conservatively. Keep the exact residual and display its disposition.

A funding observation specifies interval, settlement schedule, sign convention, price basis, notional denominator, and whether it is observed, estimated, or settled. Normalize settled funding as positive when received by this account and negative when paid. “Positive funding” alone does not identify this account’s income. Annualizing one interval is a labeled simple annualization, not expected net APY. Price observations distinguish oracle, mark, bid/ask, and executable quote, with source and expiry. USDC, USDT, USD, wrapped assets, and similarly named tokens are distinct identities.

For a qualified linear instrument, signed residual base exposure is spot quantity plus signed contract quantity times its verified base multiplier; shorts are negative. Store price-valued exposure separately. Margin eligibility, collateral haircuts, maintenance requirements, and withdrawable balance come from the qualified account model, not a generic equity calculation. Displayed liquidation estimates are not execution guarantees.

## 3. Equity, net PnL, and allocation accounting

Choose the accounting boundary explicitly: portfolio, individual account, or strategy. A transfer between strategies is internal to the portfolio but a capital flow at each strategy boundary. Record both perspectives through linked entries, not duplicated income.

For a common reporting currency and consistent valuation methodology:

**Net PnL = ending equity − starting equity − external contributions + external distributions.**

Equity comprises uniquely represented assets and contractual receivables, less liabilities and accrued unpaid fees. An adapter must identify what its reported equity already includes. Use either its complete equity contribution or a reconciled decomposition; never add spot collateral, perp notional, settled funding, or PnL again when already included. Reservations reduce available capital, not equity. Unknown or unpriced components make the valuation incomplete; they are not zero.

Deposits and withdrawals are capital flows. Bridge movements between owned accounts are internal transfers. An in-flight claim is represented once; source funds and destination funds cannot both remain spendable. Realized funding, basis/price PnL, financing, trading/transfer/network costs, platform fees, and rewards have separate categories. A cost already reflected in balances is attributed through the ledger, not subtracted from reconciled equity a second time. A failed transaction can still incur a fee.

For reporting attribution, use moving weighted-average entry prices per attributed position episode, excluding separately reported fees. Reconcile quantities after fees paid in the traded asset; record the fee-token inventory disposition and expense at the event valuation. This is product performance accounting, not a tax-lot method. Preserve venue-reported realized PnL separately when its methodology differs. A discrepancy remains an explicit reconciliation error rather than being assigned to “other profit.”

For matched linear exposure `q`, the closed-pair diagnostic is funding plus `q × [(spot exit − perp exit) − (spot entry − perp entry)]`, less all costs. Partial fills use actual quantities and timestamps. This shortcut cannot price inverse contracts, changing hedge ratios, or liquid-staking underlyings without a qualified instrument model.

Publish mark-based net equity separately from an estimated executable exit value after depth, impact, fees, and settlement costs. Missing exit liquidity prevents an executable-value claim. Account PnL, time-weighted strategy performance, and cash-flow-sensitive investor returns are separate metrics; their methodology must be accepted before display. Fee charging is disabled until schedules, accrual/crystallization, cash-flow adjustment, and any performance high-water mark are specified. Forecasts must disclose total committed capital, idle reserve, holding horizon, and uncertainty; unknown costs cannot become zero.

## 4. Independent state dimensions

Persist independent dimensions. Revocation does not close a position; a filled order does not prove funds reached the owner.

| Dimension | Contract |
| --- | --- |
| Strategy lifecycle | `PROPOSED → FUNDING → ENTERING → OPEN`; `ADJUSTING` returns to `OPEN`; `EXITING` reaches `CLOSED` only after verified exposure disposition. `ABORTED` applies before any position was established. |
| Operation lifecycle | `DRAFT`, `AWAITING_AUTHORIZATION`, `READY`, `RUNNING`, `WAITING_EXTERNAL`, `RECONCILING`, `SUCCEEDED`, `FAILED`, `CANCELED`. Results list actual effects independently of the requested outcome. |
| Order lifecycle | `NOT_SUBMITTED`, `SUBMITTED`, `OPEN`, `TERMINAL`, `UNKNOWN`; terminal reason and cumulative filled quantity are separate. A canceled order may have fills. |
| Transaction lifecycle | `NOT_SUBMITTED`, `SUBMITTED`, `OBSERVED`, `CONFIRMED`, `FINALIZED`, `FAILED`, `EXPIRED`, `UNKNOWN`, `ORPHANED`, where applicable to the transport. |
| Hedge / margin | Separately `WITHIN_POLICY`, `OUTSIDE_POLICY`, or `UNKNOWN`, with measurements, thresholds, and evidence. |
| Data / authority | Data: `CURRENT`, `STALE`, `GAPPED`, `UNAVAILABLE`. Authority per action: `UNPROVEN`, `VALID`, `EXPIRED`, `REVOKED`, `INSUFFICIENT`. |
| Automation | `ENABLED`, `PAUSED_OWNER`, `PAUSED_RECONCILIATION`, `PAUSED_INCIDENT`; does not overwrite economic state. |
| Withdrawal | `REQUESTED`, `RESERVED`, `UNWINDING`, `WAITING_SETTLEMENT`, `WAITING_VENUE`, `WAITING_TRANSFER`, `PAYABLE`, `PAID`, `BLOCKED`, `CANCELED`. Retain the blocked stage. |

`SUCCEEDED` requires documented postconditions and the capability’s accepted finality, not HTTP success. `FAILED` never means “nothing happened”; preserve partial effects. Unknown exposure keeps an operation reconciling/waiting. `CANCELED` requires that pending execution cannot still change exposure, although prior fills remain real. `CLOSED` requires no unresolved linked orders and zero remaining strategy exposure, or an explicit owner-approved transfer of exact residual inventory out of the strategy. That residual remains in portfolio accounting and withdrawal status.

## 5. Authority and enforcement contract

A policy binds actor, owner/account, eligible assets/venues, action classes, amount/notional limits, margin/reserve rules, price bounds, concentration, intervention thresholds, expiry, destination, and version. Each constraint records its enforcement layer and evidence. Missing required limits block delegated new exposure; they do not erase owner recovery access.

| Control | Required enforcement and representation |
| --- | --- |
| Spending, destinations, allowed programs | Claim hard enforcement only after the actual program or venue rejects violations. UI allowlists alone are service policy. |
| Agent trade/transfer/withdraw permissions | Verify each action separately. Internal collateral transfers are not external withdrawals; trade authority is not external-wallet spending authority. |
| Exposure, freshness, turnover, profitability | Deterministic service checks unless a verified execution guard enforces them. A compromised signer may bypass service-only controls. |
| Price and quantity limits | Bind executable order/swap parameters and check postconditions; distinguish hard transaction bounds from estimated market outcomes. |
| Margin/loss interventions | Service triggers for permitted actions, never guaranteed loss caps or guaranteed completion. |
| Pause, revocation, upgrades | Record actual onchain/venue behavior, privileged actors, scope, and owner escape path; do not infer it from a UI toggle. |

Trading, canceling, adding/removing margin, internal transfers, bridging, and owner payout are distinct permissions. Recheck effective authority immediately before submission; local policy approval is insufficient. Expiry or revocation stops unauthorized future submissions but does not cancel every previously accepted order automatically. An upgradeable program’s authority is part of custody disclosure.

No account may withdraw to an arbitrary operator destination. Destination changes require an authenticated owner-authorized change and invalidate incompatible pending plans. Funding an existing reserve does not authorize taking additional capital from an external wallet. AI can draft/explain policy proposals; only explicit authorization and deterministic checks permit signing. An automated reduction may reduce perp risk while increasing combined directional exposure, so portfolio consequences must also be evaluated.

## 6. Intent, idempotency, and uncertain outcomes

Before submission, persist an operation, immutable canonical intent hash, policy/account revisions, instrument/route, precise amounts, quote expiry, reservations, and expected postconditions. Scope idempotency to owner/account/operation type and client key. The same key and same payload returns the original operation; a changed payload conflicts. Policy changes never silently rewrite submitted intent.

Unresolved operations retain their idempotency record; retention cannot make an uncertain action eligible for replay as new. Keep non-secret signer and authorization references in the journal, never private keys or signing credentials.

Use a durable per-account coordinator and fencing/revision checks for manual actions, automation, and withdrawals. Reserve capital for executable live orders and unknown submissions. Persist venue client-order identity or signed transaction identity before broadcasting. Venue signer/nonce coordination may span multiple accounts and must follow the adapter’s verified semantics.

A timeout, disconnected stream, or server error creates `UNKNOWN`, not a new order. Reconcile using order IDs, fills, signatures, account state, and authoritative history. Do not release reservations or create replacement exposure merely because a lookup temporarily returns nothing. Resubmit identical bytes/identity only if the adapter proves that safe; otherwise wait or require a resolved replacement procedure. Expired transactions require evidence they can no longer land and reconciliation of any earlier attempts.

Deduplicate events using canonical venue event identity, including network/account scope. Retries, reconnects, and overlapping historical ingestion must not duplicate fills, funding, fees, or payouts. A cancel acknowledgment is not final evidence of zero fills: reconcile the cancellation race. External owner trades or transfers invalidate affected plans and pause conflicting automation until attribution and reservations reconcile.

## 7. Paired execution and risk controllers

A plan declares leg sequence, quantity bounds, temporary exposure allowance, time-based intervention, price limits, and authorized recovery actions. Size the second leg from actual usable first-leg inventory, including asset-denominated fees and lot rounding. Open orders count as potential exposure. The controller must compare actual and worst-case executable exposure, not just intended hedge size.

Same-chain composition is gated on supported instructions and explicit postconditions. A successful transaction containing a partial fill or no-op does not prove a matched pair. Validate program, account and mint identities, preconditions, and resulting quantities. Cross-chain steps cannot roll back settled trades; use persisted reconciliation and explicitly authorized compensating actions.

Separate hedge, margin, allocation, and withdrawal controllers. A price move with unchanged matched linear quantities need not cause hedge turnover. ADL, liquidation, fills, or external trades require quantity reconciliation even without a recognized liquidation event. A negative funding interval triggers a forward net-return decision under policy, not automatic reversal or unbounded rotation. Idle capital remains idle unless its alternative use is authorized.

New exposure requiring stale or missing data is blocked. Emergency reductions require their own verified minimum evidence and bounds; neither “reduce-only” nor “emergency” bypasses permissions. An unavailable venue can prevent repair, so show unresolved exposure rather than claiming protection succeeded.

## 8. Complete withdrawal contract

Withdrawals apply to the individual owner’s attributed capital, without share issuance/burning. Requests specify account scope, settlement asset/network, verified destination, fees, and either `EXACT_NET` or `ALL`. `EXACT_NET` specifies the destination amount and maximum total debit; enable only when the route can honor those semantics. Otherwise return unsupported and offer an explicitly reviewed alternative. `ALL` specifies included balances and the disposition of gas reserves and unsellable residual assets.

The coordinator reserves requested capital, blocks its redeployment, reconciles/cancels conflicting orders, and plans any partial or full unwind. Partial withdrawal reduces the remaining strategy consistently with its mandate and reserve requirements. It cannot remove essential margin merely because a cash balance is visible.

Track every stage separately: actual leg fills; unrealized-to-realized settlement; venue-withdrawable balance; venue request/queue; internal sweep; bridge burn/claim/delivery where applicable; final owner payout. Closing a short, accepting a venue request, broadcasting a transfer, and confirming destination receipt are different events. A dropped venue request returns to a reconciled blocked/retryable stage, not paid. Retry requires proof the previous request cannot also pay.

Partial delivery records exact delivered and outstanding amounts. Do not mark `PAID` until the requested destination obligation is satisfied at required finality and all included residual obligations are settled or explicitly accepted by the owner. Unknown bridge delivery retains an in-flight claim, blocks duplicate payout, and exposes recovery status. Dust, unused deposited cash, and settlement sweeps cannot disappear behind “position closed.”

An owner-approved change to an exact-net obligation creates a versioned amendment; it cannot retroactively portray underpayment as fulfillment of the original amount.

Cancellation affects only unsubmitted or proven cancelable steps. Already delivered funds remain delivered; filled unwinds are not automatically reopened. Revoked authority produces `BLOCKED` with exact missing permission and a verified owner recovery path; it never manufactures permission. Full account shutdown separately reconciles residual orders, balances, and delegated authority. Withdrawal cannot promise instantaneous completion when venue or transfer finality imposes waiting.

## 9. API and error semantics

Mutation endpoints return an operation identifier and status URL; `GET` exposes domain state, progress, actual effects, reservations, evidence, and permitted next actions. A successful HTTP response describes request handling, not economic settlement.

| HTTP | Required meaning |
| --- | --- |
| `200` / `202` | Existing/completed resource or accepted asynchronous work; idempotent replay returns the same operation. `202` may contain an unknown/reconciling execution outcome. |
| `400` / `422` | Malformed request or invalid financial semantics, including unsupported amount precision. No unacknowledged coercion. |
| `401` / `403` | Authentication failure or missing effective permission. |
| `409` / `412` | Idempotency mismatch, conflicting mutation, or stale account/policy/quote precondition. |
| `429` | Rate/capacity limit with retry metadata where known. |
| `5xx` | Service failure; never proof that a venue rejected or failed to execute. Reconcile the existing operation. |

Errors contain stable code, operation ID when created, failed stage, known economic effects, evidence, retry classification (`NEVER`, `RECONCILE_FIRST`, `SAFE_SAME_IDENTITY`, `NEW_APPROVAL`), and owner action if required. Capability failures are typed; unsupported financial actions cannot return placeholder orders. A blocking predicate is distinct from a transient exception. Polling cannot trigger a new mutation.

### Decision and UI projection

A decision has `ALLOW`, `ABSTAIN`, or `BLOCKED` status, reason codes, an input/constraint hash, account revision and policy version. These are decision states, not transaction states. Only a current `ALLOW` decision with effective authority can produce an executable intent. User text and selected context must both reach the decision input where applicable. An executor fixture cannot supply this evidence on behalf of the planner.

Responses expose the operation, independent execution dimensions, actual effect references, and allowed next actions. The frontend renders this projection rather than inferring business success from HTTP or a resolved promise.

| Authoritative observation | Required UI meaning |
| --- | --- |
| `ABSTAIN` / `BLOCKED` decision | Explain the reason; no executable submit or synthetic receipt |
| Awaiting owner approval/signature | Approval/signature required; no submitted claim |
| Signature obtained, no broadcast evidence | Signed, not yet submitted |
| Broadcast accepted, required confirmation absent | Submitted; confirmation pending |
| Confirmed transaction, economic postconditions unreconciled | Confirmed; reconciling resulting position |
| One leg partial/failed or exposure unknown | Show exact known effects and incomplete/reconciling status |
| Unknown delivery/result | Outcome unknown; reconciliation underway; no blind replacement action |
| Withdrawal requested/unwinding/queued | Show current stage and outstanding amount; no paid claim |
| All payout obligations confirmed | Paid, with destination evidence |

Recheck version/freshness/authority at execution time; a previously rendered allowed action is not perpetual permission. Test these projections through the API and UI, including a `200` response with blocked business status.

## 10. Required acceptance evidence

These cases are product gates, not optional implementation-shaped tests. Deterministic fixtures establish logic; adapter behavior, authority, and finality require actual capability evidence in an authorized environment. Mocks cannot clear integration gates.

| Case | Required observable result |
| --- | --- |
| Duplicate request after response loss | One economic intent; replay exposes the original operation; no duplicate order or payout. |
| First leg fills; second rejects or is unknown | Exact residual exposure persists; no false paired success; permitted recovery is explicit. |
| Token fee or lot rounding reduces spot | Hedge uses actual received quantity; residual and costs reconcile. |
| Cancel races a partial fill | Filled quantity remains recorded and reserved exposure updates correctly. |
| Stream gap, reorg, or delayed finality | Provisional evidence cannot become final success; replay reconciles without duplicate accounting. |
| Revocation during exit | Already accepted actions remain tracked; later unauthorized steps stop; owner recovery remains visible. |
| Matched quantities, falling margin | Margin intervention is evaluated independently; no unnecessary quantity rebalance. |
| ADL or direct owner trade removes short | Fresh venue inventory changes hedge state even without a liquidation notification. |
| Negative funding and costly rotation | Forward economics and approved persistence govern action; no automatic sign-flip strategy. |
| Partial withdrawal during open orders | One coordinator protects reserved capital and the remaining mandate; no double spending. |
| Closed legs, delayed/dropped venue payout | Position and withdrawal statuses differ; outstanding entitlement remains visible. |
| Duplicate funding, internal bridge, fee accrual | Deposit/transfer is not profit; each economic event affects equity once. |
| Unsupported account mode or asset alias | Explicit gate; no guessed balance formula or ticker-based hedge. |
| Service bypass attempt | Hard-constraint claims fail closed at their claimed layer; service-only limits are labeled honestly. |

## 11. Source and decision boundary

The following primary documentation informed failure cases and adapter requirements. It establishes published behavior, not VIDA readiness. This document’s contracts are VIDA design decisions. Record implementation evidence and subsequent changes separately.

- [Kimia opening](https://docs.kimia.live/getting-started/first-position), [closing](https://docs.kimia.live/using-kimia/closing), and [risks](https://docs.kimia.live/safety/risks): actual-fill sizing, intermediate exposure, uncertain outcomes, and residual closing states.
- [Kimia vault](https://docs.kimia.live/using-kimia/kimia-vault) and [custody disclosures](https://docs.kimia.live/safety/your-money): distinctions among application policy, onchain authority, and upgrade power.
- [Hyperliquid account modes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes), [funding](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding), [exchange actions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint), and [agent nonces](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets): mode-specific balances, funding conventions, distinct transfer permissions, and signer coordination.
- [Phoenix accounts](https://docs.phoenix.trade/sdk/accounts), [collateral authority](https://docs.phoenix.trade/sdk/collateral), [withdrawals](https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral), and [orders](https://docs.phoenix.trade/phoenix/matching-engine/order-types): capabilities requiring separate qualification.
- [Solana transactions](https://solana.com/developers/docs/core/transactions) and [Jupiter swap construction](https://developers.jup.ag/docs/api-reference/swap/build): composition must be proven for the chosen route and postconditions.
