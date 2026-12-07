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
| C09 | Wallet signing and transaction serialization | SIMULATED (instrumented WebCrypto Wallet Standard UI E2E; live extension unverified) | `@wallet-standard/app@1.1.1` + `@solana/wallet-standard-features@1.5.0` wired to unsigned `@solana/kit` txs + `solana:signMessage` Ed25519 challenge auth; Chromium E2E passed (`tests/e2e/trade-ui.spec.ts`). Local `Phantom v26.44.0` (`bfnaelmomeimhlpmgjnjophhpkkoljpa`) probed in isolated profile (`2026-12-07`): injects `window.phantom.solana` and creates a recovery-phrase wallet, but Developer Settings exposes `Testnet Mode` (`Devnet`/`Testnet`) + `Auto-Confirm on localhost` without a user-editable custom `http://127.0.0.1:8899` RPC setting or headless popup automation, so `C09` remains `SIMULATED`. |
| C10 | Hyperliquid native agent actions | READ_ONLY_VERIFIED / EXECUTION_BLOCKED | Verified `/info` (`metaAndAssetCtxs`, `spotMetaAndAssetCtxs`, `extraAgents`, `openOrders`) live (`testnet` & `mainnet`); EIP-712 `/exchange` order submission & `approveAgent` remain **BLOCKED** (no EVM `secp256k1` signer or funded Testnet account). |
| C11 | Hyperliquid account modes | READ_ONLY_VERIFIED (`userAbstraction` + `clearinghouseState` + `spotClearinghouseState`) | Verified `default` split spot-vs-perp margin parsing (`src/adapters/hyperliquid.ts`); unified/portfolio margin execution remains unverified until funded EVM Testnet proof. |
| C12 | Hyperliquid route in permitted test environment | BLOCKED (Read-only `/info` OK; `/exchange` order & Testnet faucet blocked) | `tests/p6-hyperliquid-parity.test.ts` proves live `/info` `SOL` discovery (`szDecimals: 2`, `1h` funding, `$10` min notional); no EVM EIP-712 Testnet order execution verified. |
| C13 | Solana + Hyperliquid coordination | NON_ATOMIC_PLANNER_ONLY / BRIDGE_BLOCKED | `planCrossChainSolanaSpotHyperliquidShort` models separate Solana + Hyperliquid legs (`atomic: false`, `rollbackPossible: false`, compensating spot unwind); Arbitrum/Hyperliquid bridging remains **UNVERIFIED_UNAVAILABLE**. |
| C14 | Full Trade lifecycle | FROZEN (local Surfpool P3 UI/API/SQLite app; deployed P0/P2 BLOCKED) | 7-screen Next.js Trade app (`app/`, `components/trade-terminal.tsx`), `VidaSqliteStore` (`node:sqlite` + savepoints + `leg_attempts` + `auth_challenges`/`auth_sessions`/`prepared_action_bindings`), per-account locking, atomic crash-safe settlement, conservative tick bounds, external-change detection, `/api/state` auth isolation (`8/8` `npm run test:surfpool`, `40/40` `npm test`, `1/1` Playwright E2E). |
| C15 | Full Managed lifecycle | LOCAL LIFECYCLE BUILT (`P5.1`–`P5.5` verified; live browser wallet E2E & on-chain Managed API tx binding recorded for `P7`) | `VidaManagedService` + SQLite `managed_*` tables + multi-worker lease + `UNKNOWN` restart recovery + multi-stage withdrawal + `/api/managed/*` + `ManagedDashboard`. External custody enforcement uses `programs/vida_managed` (`P4.1` Surfpool verified); API deposit/payout receipt verification tracked for P7 hardening. |
| C16 | End-user demand and economic viability | NOT_VALIDATED | Separate trader/depositor evidence, complete costs and size/capacity evaluation |
| C17 | VIDA managed custody and program integration | LOCAL SIMULATED (P4.1 Custody PDA & CPI primitives proven on Surfpool; P4.2 keeper & deployed Devnet BLOCKED) | `programs/vida_managed` + `src/managed/` proven via `cargo test -p vida_managed` (`3/3`) and `npm run test:p4` (`1/1` live Surfpool SBF flow + 11 adverse rejections); Phoenix onboarding capability activation remains fixture-admin-gated locally; full P4.2 keeper orchestration & deployed Devnet/mainnet remain open. |

## Dependency lock record — fill during P0

| Field | Current value |
| --- | --- |
| Work environment / OS | Windows (WSL2 Ubuntu `24.04.2 LTS` qualified for SBF builds & Surfpool `1.9.0`) |
| Antigravity surface and version | Antigravity IDE |
| Node / package manager / runtime | Node `v24.15.0`, npm `11.12.1` (`package-lock.json`) |
| Frontend and API framework | `next@15.5.12`, `react@19.3.1`, `react-dom@19.3.1`, `tailwindcss@4.3.5`, `lucide-react@1.88.0`, `node:sqlite` (built-in ACID WAL) |
| Solana client and wallet integration | `@solana/kit@8.6.0`, `@solana/sysvars@8.6.0`, `@wallet-standard/app@1.1.1`, `@solana/wallet-standard-features@1.5.0` (unsigned `compileTransaction` + server `verifySignedTransactionAgainstPrepared`; instrumented WebCrypto E2E passed; live Phantom/Solflare extension not present) |
| Jupiter API schema/version | Swap V2 `https://api.jup.ag/swap/v2/order` & `/build` (verified mainnet HTTP 200; no devnet spot qualification) |
| Phoenix SDK exact version and program identity | `@ellipsis-labs/rise` `0.13.0` (lockfile, dedupes `@solana/kit@8.6.0`, MIT, `engines.bun: >=1.4.4`, imports/derives PDAs in Node `v24.15.0`; Legacy `@ellipsis-labs/phoenix-sdk` excluded). Localnet fixture program IDs: `phoenixEternal` `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, `ember` `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` |
| Rust / program framework / test runtime | `rustc 1.100.1` / `cargo 1.100.1` (`rust-toolchain.toml`), `solana-cli 4.4.2`, `cargo-build-sbf 4.5.0` (platform-tools `v1.57`), native `solana-program =2.2.1` + `borsh =1.5.7` (`Cargo.lock`), tested via `cargo test -p vida_managed` and Surfpool `1.9.0` (`scripts/p4-managed-program.test.ts`) |
| Hyperliquid SDK/API and account modes | P6 qualification; do not preinstall |
| Dependency override and rationale | None |
| Lockfile owner | Implementation owner |
| Validation evidence | `npm run typecheck` (exit `0`), `npm test` (`40/40` offline P1/P2/P3 tests), `npm run build` (Next.js production build), `npm run test:surfpool` (`8/8` Surfpool tests), `cargo test -p vida_managed` (`3/3`), `npm run test:p4` (`1/1` live SBF Surfpool flow + 11 adverse rejections), `npm run test:e2e` (`1/1` Playwright WebCrypto E2E prior to P4.1); Phantom `v26.44.0` isolated-profile probe blocked on custom `127.0.0.1:8899` RPC settings & interactive popup boundary (`2026-12-07`) |

For each selected dependency record: official publisher/source, exact version or immutable revision, exports actually used, peers, supported runtime, license, reproducible install command, proof command and evidence ID. Verify wallet signing and serialization after any relevant change. Check the dependency graph for incompatible duplicate client versions; an override is not proof of compatibility.

Use targeted installs, not a speculative bundle of all future SDKs. Do not install from an unreviewed moving Git branch or silently update the entire stack. Do not transplant Axiom's SDK 2.91.0 into VIDA.

Current migration example: Velocity's documentation describes a different deployment and collateral/feature semantics from Drift. If evaluating it, qualify it separately; do not reuse old Drift addresses or USDC assumptions. https://docs.velocity.exchange/developers/migrate-from-drift

## Evidence refresh

Requalify affected rows when package/program/API, account mode, supported network, signer model or relevant execution rules change. Runtime market/account freshness is checked on every action; saved documentation evidence is not a live state snapshot.


| C18 | Velocity Devnet perpetuals (`@velocity-exchange/sdk@0.27.0`) | BLOCKED | Program `vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P` & `SOL-PERP` active on Devnet; blocked on Windows `yellowstone-grpc` NAPI binary and undocumented `<FAUCET_PROGRAM_ID>` for `dUSDT` (`GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`). |
| C19 | Raydium Devnet spot (`@raydium-io/raydium-sdk-v2@0.2.88-alpha`) | EXECUTED_TEST (dwSOL/dUSDC only) / BLOCKED (SOL/dUSDT) | Forward/reverse CLMM swaps confirmed on `dwSOL/dUSDC` (`FXAXqgjNK6JVzVV2frumKTEuxC8hTEUhVTJTRhMMwLmM`); `0` Devnet pools exist for Velocity `dUSDT` (`GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`). |

| C20 | Surfpool 1.9.0 local mainnet-fork (`http://127.0.0.1:8899`) | SIMULATED (Jupiter spot executed; Phoenix blocked by external co-signer/keeper) | Jupiter V2 `/build` `SOL <-> USDC` swaps confirmed & reconciled locally (`56fX9j...xUo7C`, `4J2CYT...jVSBc`). Unmodified Phoenix mainnet-fork requires external onboarding co-signer `EzkM8Y...2P4Z` & spline `oracleAuthority` `8wTcJd...CMidR`. |

| C21 | P2/P3 local Surfpool Trade slice & execution integrity (`Jupiter V2 + Phoenix @ellipsis-labs/rise`) | FROZEN LOCAL SIMULATED (local Surfpool 1.9.0; deployed P0/P2 remain BLOCKED) | `40/40` `npm test`, `8/8` `npm run test:surfpool` (`S2.1`–`S2.8`), `1/1` Playwright `npm run test:e2e`. Wallet-signed challenge auth, strict `/api/state` auth boundaries (`200`/`401`/`403`), strict `PreparedActionBinding`, `leg_attempts` mutex & single-commit SQLite settlement, live Phoenix tick price bounds, external collateral protection (`S2.8`), and abrupt `exit(137)` crash recovery (`P3.6`, `S2.7`). |

| C22 | P4.1 `programs/vida_managed` Custody PDA, CPI Allowlists & Bounded Keeper Delegation | BUILT & LOCAL SIMULATED (Surfpool `1.9.0`; deployed Devnet BLOCKED) | `cargo build-sbf` (`132K`), `cargo test -p vida_managed` (`3/3`), `npm run test:p4` (`1/1` live Surfpool SBF execution): `InitializeAccount`, `OwnerDepositSpl`, `ExecutePhoenixDeposit`, `ExecuteJupiterSwap` (`wrapAndUnwrapSol=false`), `ExecutePhoenixOrder` (SHORT & `ReduceOnly`), `SetPaused`, unilateral owner recovery without keeper, `ExecutePhoenixWithdrawToCustody`, `OwnerWithdrawSpl`, `UpdatePolicy`, `SetKeeper`, and all 11 adverse rejections (`6004`–`6017`). Note local upgrade authority rests with the local deployer keypair and Phoenix `SetTraderCapabilitiesDelegated` requires fixture admin. |
