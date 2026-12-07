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
| Work environment / OS | Windows (WSL2 Ubuntu available; no Rust/Solana/Anchor installed) |
| Antigravity surface and version | Antigravity IDE |
| Node / package manager / runtime | Node `v24.15.0`, npm `11.12.1` (`package-lock.json`) |
| Frontend and API framework | Not selected (deferred until route blockers resolved) |
| Solana client and wallet integration | `@solana/kit` `8.6.0` (lockfile), `@solana/sysvars` `8.6.0` (devnet RPC + finalized CLI test-keypair SOL transfer verified; programmatic browser-wallet handoff boundary `src/wallet/wallet-handoff.ts` tested offline & against Surfpool signer; live browser-extension DOM signing UI not built) |
| Jupiter API schema/version | Swap V2 `https://api.jup.ag/swap/v2/order` & `/build` (verified mainnet HTTP 200; no devnet spot qualification) |
| Phoenix SDK exact version and program identity | `@ellipsis-labs/rise` `0.13.0` (lockfile, dedupes `@solana/kit@8.6.0`, MIT, `engines.bun: >=1.4.4`, imports/derives PDAs in Node `v24.15.0`; Legacy `@ellipsis-labs/phoenix-sdk` excluded). Localnet fixture program IDs: `phoenixEternal` `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, `ember` `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` |
| Rust / program framework / test runtime | Not installed (WSL2 Ubuntu path available for P4) |
| Hyperliquid SDK/API and account modes | P6 qualification; do not preinstall |
| Dependency override and rationale | None |
| Lockfile owner | Implementation owner |
| Validation evidence | `npm run typecheck` (exit `0`), `npm test` (`26/26` P1 + P2 regression tests), `npm run test:surfpool` (`3/3` Surfpool integration tests), `npx tsx scripts/p2-local-vertical-slice.ts` (corrected local slice + 150-slot withdrawal), `p0-devnet-transport.ts` finalized transfer `5LvaYy...WiHe9S`; Phoenix Devnet null & Vite/browser UI not built (2026-12-07) |

For each selected dependency record: official publisher/source, exact version or immutable revision, exports actually used, peers, supported runtime, license, reproducible install command, proof command and evidence ID. Verify wallet signing and serialization after any relevant change. Check the dependency graph for incompatible duplicate client versions; an override is not proof of compatibility.

Use targeted installs, not a speculative bundle of all future SDKs. Do not install from an unreviewed moving Git branch or silently update the entire stack. Do not transplant Axiom's SDK 2.91.0 into VIDA.

Current migration example: Velocity's documentation describes a different deployment and collateral/feature semantics from Drift. If evaluating it, qualify it separately; do not reuse old Drift addresses or USDC assumptions. https://docs.velocity.exchange/developers/migrate-from-drift

## Evidence refresh

Requalify affected rows when package/program/API, account mode, supported network, signer model or relevant execution rules change. Runtime market/account freshness is checked on every action; saved documentation evidence is not a live state snapshot.


| C18 | Velocity Devnet perpetuals (`@velocity-exchange/sdk@0.27.0`) | BLOCKED | Program `vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P` & `SOL-PERP` active on Devnet; blocked on Windows `yellowstone-grpc` NAPI binary and undocumented `<FAUCET_PROGRAM_ID>` for `dUSDT` (`GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`). |
| C19 | Raydium Devnet spot (`@raydium-io/raydium-sdk-v2@0.2.88-alpha`) | EXECUTED_TEST (dwSOL/dUSDC only) / BLOCKED (SOL/dUSDT) | Forward/reverse CLMM swaps confirmed on `dwSOL/dUSDC` (`FXAXqgjNK6JVzVV2frumKTEuxC8hTEUhVTJTRhMMwLmM`); `0` Devnet pools exist for Velocity `dUSDT` (`GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`). |

| C20 | Surfpool 1.9.0 local mainnet-fork (`http://127.0.0.1:8899`) | SIMULATED (Jupiter spot executed; Phoenix blocked by external co-signer/keeper) | Jupiter V2 `/build` `SOL <-> USDC` swaps confirmed & reconciled locally (`56fX9j...xUo7C`, `4J2CYT...jVSBc`). Unmodified Phoenix mainnet-fork requires external onboarding co-signer `EzkM8Y...2P4Z` & spline `oracleAuthority` `8wTcJd...CMidR`. |

| C21 | P2 local Surfpool vertical slice (`Jupiter V2 + Phoenix @ellipsis-labs/rise`) | SIMULATED (local Surfpool 1.9.0; deployed P0/P2 remain BLOCKED) | Corrected `ENTER_PAIR` (`USDC -> SOL` + `-16` lots SOL-PERP short sized from `161,103,243` swap lamports, `3t1quU...`, `4FLQ5n...`), `EXIT_PAIR` (`ReduceOnly` + attributed-only spot sell, `4vL2EB...`, `42VVAT...`, `finalPerpBaseLots: 0`, `finalLifecycle: CLOSED`), 150-slot withdrawal cooldown (`5uKvwQ...`, `1,000,000` `fakeUsdc` `PAID`), and fail-closed service/partial-failure/wallet-rejection tests (`26/26` `npm test`, `3/3` `npm run test:surfpool`). Uses local fixture authorities and distinct `EPjFW...`/`CN3tY...` mints. |
