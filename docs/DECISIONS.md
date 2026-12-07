# VIDA decisions

This is the stable decision register. Read relevant IDs when a task touches them. Do not reopen accepted product decisions without a user change or concrete new evidence. Accepted designs are not runtime capability claims.

| ID | Status | Decision | Rationale / reconsideration trigger |
| --- | --- | --- | --- |
| D01 | Accepted by user | Product name is VIDA | Use consistently; no domain/trademark clearance claimed |
| D02 | Accepted by user | Full Trade and Managed experiences | Preserve Kimia-like lifecycle and enhance it; no deadline-driven replacement with a recovery-only tool |
| D03 | Accepted baseline | Funding-position lifecycle is the product focus | Discover, evaluate, fund, enter, manage, exit and withdraw |
| D04 | Accepted baseline | Managed uses separate user accounts/policy vaults | Individual mandates and ownership; reconsider pooling only with explicit cost/customer evidence and a new NAV/redemption design |
| D05 | Accepted baseline | One shared domain/accounting/execution engine; distinct account controllers | Prevent inconsistent performance and confused signing authority |
| D06 | Accepted baseline | Solana execution/control is central | Jupiter and Phoenix are candidates; exact route requires P0/P2/P4 proof |
| D07 | Accepted scope | Hyperliquid route parity is P6 | Retain the current Kimia-like route with its distinct permission, account-mode and cross-chain semantics |
| D08 | Accepted baseline | Deterministic numerical and permission checks govern actions | AI explanation/proposal cannot grant authority or invent financial terms |
| D09 | Accepted baseline | Report complete net performance, separate deposits/rewards | Gross funding does not equal capital return |
| D10 | Accepted baseline | Recovery and withdrawal are first-class flows | Close, venue settlement and beneficiary payout differ |
| D11 | Accepted boundary | Atomic claims apply only to demonstrated same-transaction invariants | A cross-chain compensation cannot undo a settled action |
| D12 | Accepted boundary | Pooled shares, PT/YT, exchange, stablecoin and prediction features are outside baseline | Add only through an explicit extension decision, not incidental agent scope expansion |
| D13 | Accepted workflow | One owner for dependencies/shared contracts; bounded parallel tasks | Avoid simultaneous incompatible SDK or wallet rewrites |
| D14 | Accepted workflow | Compact root AGENTS + STATUS + relevant detailed sections | Reduce repetitive scans and duplicated context |
| D15 | Accepted workflow | Phases advance on evidence | Files, mock screens, zero-test passes and direct DB approval injection do not prove integration |
| D16 | Proposed; P0 decides | TypeScript application/domain/worker code, Solana program where required, one package manager | Verify exact runtime, SDK/client compatibility and existing repo before selecting framework/versions |
| D17 | Unresolved | Supported initial assets, account modes and numeric mandate limits | Need venue metadata, test proof and economic/risk evaluation; fail closed where required values are unset |
| D18 | Unresolved | Executable nonproduction environment for the Solana route | Verify availability/artifacts; no automatic real-fund fallback |
| D19 | Unresolved | Fee schedule and minimum account size | Need customer/economic evidence; no charged default invented by an agent |
| D20 | Unresolved | Production operator, jurisdiction and live-capital release model | Separate explicit review and authority before public deposits |
| D21 | Accepted reporting baseline | Moving weighted-average entry attribution, with fees separate | Reconciled cash-flow-adjusted equity is authoritative; preserve venue-method differences and do not present this as tax-lot accounting |

## Change procedure

Record an additional entry: ID, evidence/new user instruction, affected prior IDs, proposed change, effect on existing working paths and tests, and final status. Routine implementation details inside the accepted scope can be decided by the implementation owner. Fundamental custody/product changes require a concrete reviewable decision; do not ask permission for ordinary fixes.

Never silently convert a blocked runtime capability into an accepted feature. An implementation workaround must preserve the original economic and permission contract or be recorded as a change.


| D22 | Accepted P0 isolation | Qualify Velocity (`0.27.0`) and Raydium (`0.2.88-alpha`) in `.local/qualify-velocity-raydium/` without modifying VIDA's `@solana/kit@8.6.0` lockfile; Velocity+Raydium Devnet route remains BLOCKED | `@velocity-exchange/sdk` requires `@solana/web3.js@1.99.0` and `@triton-one/yellowstone-grpc` (no Windows NAPI), `<FAUCET_PROGRAM_ID>` is undocumented, and Raydium Devnet has 0 `SOL/dUSDT` pools. Reopen when `<FAUCET_PROGRAM_ID>` + Linux/WSL2 execution or alternative qualified route is provided. |

| D23 | Accepted P1 completion & P0 gate preserved | P1 gate marked PASSED (`14/14` tests on clean clone); P0 remains BLOCKED and P2 is NOT started | Neither Devnet (Velocity+Raydium) nor unmodified Surfpool (Phoenix+Jupiter) supports both legs end-to-end without missing faucet/onboarding authority. Do not weaken P0/P2 gates or claim local LiteSVM/Surfpool as deployed execution. |

| D24 | Accepted route & environment decision | Proceed with Phoenix (`@ellipsis-labs/rise@0.13.0`) + Jupiter Swap V2 as primary Solana route; use controlled Surfpool `127.0.0.1:8899` (`default-localnet.json` fixture) for local P2 development; pause Velocity | Surfpool local vertical slice proved real Jupiter V2 + Phoenix SBF execution on one shared local RPC. Deployed Devnet P0/P2 gates remain separate and open. Velocity evidence preserved (`D22`). |

| D25 | Accepted P2 execution & strategy correction | Enforce funding-basis pair direction (`ENTRY_BUY_SOL` `USDC -> SOL` + `FLOOR`-lot-rounded short; `ReduceOnly` close + attributed-only spot sale on exit), fail-closed authoritative service checks (`422` missing state, `403` owner mismatch), paused/withdrawal blocks on `DELEGATED`, separation of Jupiter `USDC` and Phoenix `fakeUsdc`, and Surfpool direct Raydium CLMM / Meteora DLMM route filter | Corrects the flawed `5e38248` vertical slice (`SOL -> USDC` entry, synthetic position state, premature `SUCCEEDED`, missing withdrawal cooldown/wallet rejection). Unmodified prop-AMMs (`0x25`) and multi-hop Whirlpool tick arrays (`#6023`) drift on forked Surfpool slots. Preserves all 19 P1 tests plus 7 P2 offline regression and 3 Surfpool integration tests (`BLOCKED` deployed gates unchanged). |

| D26 | Accepted P3 Trade stack & unsigned signing architecture | Pin `next@15.5.12`, `react@19.3.1`, `tailwindcss@4.3.5`, `@wallet-standard/app@1.1.1`, `@solana/wallet-standard-features@1.5.0`, and Node built-in `node:sqlite` (`VidaSqliteStore`) on localhost; compile unsigned user-paid (`feePayer === user`) transactions verified Ed25519 + byte-for-byte against persisted intents; separate Phoenix fixture onboarding admin from user trading; filter Surfpool Jupiter swaps to constant-product `Raydium` AMM pools (`onlyDirectRoutes=true`) | Preserves `@solana/kit@8.6.0` & `@ellipsis-labs/rise@0.13.0` lockfile with zero overrides; closes missing `postconditionsVerified`, omitted paired-leg checks, `FAILED`/`CANCELED` premature reservation release, caller policy/capability fallbacks, and process-restart recovery gaps (`35/35` `npm test`, `6/6` `npm run test:surfpool`, `1/1` Playwright E2E). Constant-product `Raydium` AMM avoids CLMM `#6024` tick-array drift on forked Surfpool slots. `C09` remains `SIMULATED` after probing `Phantom v26.44.0` locally (`Developer Settings` lacks custom `127.0.0.1:8899` RPC input & requires non-headless popup confirmation). |

| D27 | Accepted P3 collateral isolation, safe recovery & wallet-signed session boundary | Enforce single active strategy per Phoenix `Trader` subaccount until per-strategy program vault isolation exists in P4; store `plannedPerpCollateralAtomic`, `contributedPerpCollateralAtomic`, `unrelatedVenueCollateralBeforeAtomic`, and `withdrawnStrategyCollateralAtomic` separately; deduplicate deposit/leg settlements in SQLite savepoint transactions; block unwind/replacement while any leg is `SUBMITTED`/`UNKNOWN` until `reconcileInflightOperation` confirms on-chain finality or blockhash expiry; derive request actor strictly from Ed25519 challenge-issued `vida_session` tokens & `PreparedActionBinding` | Fixes the `15 -> 30` collateral double-count and trader-wide withdrawal leakage identified in `59d3630` review, eliminates request-body `userAddress` spoofing, supports 50%/100% partial/full close and `EXACT_NET`/`ALL` partial/full withdrawal, and keeps pre-existing unrelated Phoenix collateral untouched (`S2.5`, `S2.6`, `P3.1`–`P3.4`). |
