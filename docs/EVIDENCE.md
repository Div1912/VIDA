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


## 2026-12-07 — P0 baseline & minimal stack verification

- **Environment:** Windows, Node `v24.15.0`, npm `11.12.1`, WSL2 Ubuntu (no `rustc`/`solana`/`anchor`).
- **Git baseline:** `9a14d40` (`chore: preserve initial VIDA planning baseline`).
- **Commands:**
  - `npm run typecheck` (`tsc --noEmit`) -> exit 0.
  - `npm run p0:verify` (`tsx scripts/p0-verify.ts`) -> exit 0:
    - Solana devnet (`https://api.devnet.solana.com`): `getHealth() -> ok`, `getSlot() -> 530413287n`, `signTransactionMessageWithSigners()` -> `kteGuFgsu9xhYtCNjpchngR4nDfHhw9vjWkBVkxF76qUr9hF4TYxrNHsdprhi3wHeSisu8aomtDcv2Mw9FZdfBF` (not submitted).
    - Jupiter (`https://lite-api.jup.ag/swap/v1/quote`): SOL->USDC `100000000` -> `6257511` (`contextSlot: 478531511`).
- **P0 Gate status:** **BLOCKED (partial)** — devnet RPC, local v0 tx signing, and Jupiter quote read are verified; funded devnet signer, perp/hedge leg environment (C02–C08), and close/withdraw mechanisms remain unverified.

## 2026-12-07 — P0 targeted integration correction

- **Rise SDK (`@ellipsis-labs/rise@0.13.0`):** Installed exact version in `package-lock.json` (`@solana/kit@8.6.0` deduped, `@solana/sysvars@8.6.0`, no overrides). `npx tsx scripts/p0-rise-probe.ts` passed under Node `v24.15.0`: `BETA_USDC_MINT_ADDRESS=DPTSTVhvfzQhY8pAJL5EeqfZxf9aNKTmHErfG4R3Z1SE`, `resolvePhoenixEnv()='prod'`, derived permission PDA `6KU4gW6PDvEDCFo3oRwKvm9Y6QRuSVQtrSUMVYMmZsgo`, derived escrow PDA `DgA8he9VT2FvK4pTXRenKbXXxUhCR4M178kSaPVB3Cpp`.
- **Jupiter Swap V2 (`scripts/p0-jupiter-v2.ts`):**
  - `GET https://api.jup.ag/swap/v2/order?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=100000000` -> `HTTP 200`, `inAmount: '100000000'`, `outAmount: '6271977'`, `swapType: 'aggregator'`, `router: 'metis'`, `feeBps: 2` (mainnet quote-only read).
  - `GET https://api.jup.ag/swap/v2/build?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=100000000&taker=<TEST_TAKER>` -> `HTTP 200`, `inAmount: '100000000'`, `outAmount: '6274257'`, `computeBudgetCount: 1`, `setupCount: 4`, `swapProgramId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'`, `transactionVersion: 0` (mainnet raw instruction response; not executable on devnet).
  - Preserved prior `lite-api.jup.ag` observation (2026-12-07T14:42Z): `GET https://lite-api.jup.ag/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=100000000&slippageBps=50` -> `HTTP 200`, `inAmount: '100000000'`, `outAmount: '6257511'`, `contextSlot: 478531511`.
- **Devnet transport proof (`scripts/p0-devnet-transport.ts`):** Verified devnet cluster identity (`getGenesisHash() === 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'`), then blocked at `requestAirdrop` (`HTTP 410 Gone` on `https://api.devnet.solana.com`; `https://faucet.solana.com/api/airdrop` returned `HTTP 404`). No devnet transfer submitted or confirmed.
- **Phoenix test/localnet qualification (`Ellipsis-Labs/rise-public` @ `eee611d22791bf56f88d9ec23f83815f387658fe`):** Inspected `ts/tests/test-harness/localnet.ts` and `ts/scripts/run-sdk-localnet-ci.ts`. `RISE_SDK_LOCALNET_REQUIRE_PROGRAMS=1` requires `phoenix_eternal.so` and `phoenix_ember_program.so` (via `PHOENIX_REPO_ROOT` or `RISE_SDK_LOCALNET_*_SO`); 0 `.so` files exist in `rise-public` or `@ellipsis-labs/rise` npm package. Upstream localnet VM tests were not executed (0 executed / 0 passed / 0 failed / skipped without artifacts).
- **What this does NOT prove:** No devnet funding/submission, no browser-wallet signing, no Jupiter devnet swap, no Phoenix perp execution, and no paired spot/perp execution or withdrawal.

## 2026-12-07 — Devnet handoff, Phoenix artifact qualification, and P1 domain tests

- **Devnet funding handoff (`scripts/p0-devnet-transport.ts`):** Persists dedicated test-only signer in gitignored `.local/devnet-test-signer.json`. Verified devnet genesis `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`. Fee-payer public address: `CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop`, balance `0` (`STATUS: AWAITING_DEVNET_FUNDING`). Stopped calling deprecated `requestAirdrop`.
- **Phoenix artifact qualification (`scripts/p0-phoenix-artifact-probe.ts`):**
  - Devnet (`https://api.devnet.solana.com`, genesis `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`): `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` (`phoenix_eternal`) and `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` (`phoenix_ember_program`) are **NOT DEPLOYED** (`null`).
  - Mainnet-beta (`https://api.mainnet-beta.solana.com`, genesis `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`, retrieved `2026-12-07T09:27:36Z`):
    - `phoenix_eternal.so`: Program `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, owner `BPFLoaderUpgradeab1e11111111111111111111111`, ProgramData `B5ayDaz9HegiNZqYeBtcFqfZBVSGwjB2CJgHshoSfMQg`, deploySlot `476706611`, upgradeAuthority `GPgADQrhzGoUgLqxsZMKvSpwcLaJFVTq6gEixKhmcwpm`, `3,624,048` ELF bytes, SHA-256 `de072ffb995179fc20629f9eed1537ae43e02521edc0cba3d4c724d2409f4698`.
    - `phoenix_ember_program.so`: Program `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`, owner `BPFLoaderUpgradeab1e11111111111111111111111`, ProgramData `FMQDVS8VXVWiDDpLce8XBC7UyUqye4x6nFABARvoKkjS`, deploySlot `395020704`, upgradeAuthority `GPgADQrhzGoUgLqxsZMKvSpwcLaJFVTq6gEixKhmcwpm`, `91,480` ELF bytes, SHA-256 `cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0`.
  - **LiteSVM harness (`Ellipsis-Labs/rise-public` @ `eee611d22791bf56f88d9ec23f83815f387658fe`):** `RISE_SDK_LOCALNET_REQUIRE_PROGRAMS=1` with dumped `.so` files failed on Windows x64 (`Error: Cannot find module 'litesvm-win32-x64-msvc'`); `Test Files: 1 failed (1)`, `0` tests executed.
- **P1 domain & accounting (`src/domain/*`, `tests/p1-domain.test.ts`):**
  - Command: `npm run typecheck` -> exit `0`; `npm test` (`tsx --test tests/*.test.ts`) -> `5` passed, `0` failed, `0` skipped.
  - Covers: exact `bigint` rounding (`FLOOR`/`CEIL`/`TRUNC`), lot/decimal conversions, capital-flow-adjusted Net PnL, partial fills + base fees + funding signs + residual exposure, fail-closed `BLOCKED`/`ABSTAIN` gate, idempotency conflict (`409`), `UNKNOWN` reservation retention, and independent withdrawal stages.
  - **What this does NOT prove:** Deterministic replay fixtures only; no live venue execution, no devnet submission, and no browser-wallet flow.

## 2026-12-07 — Devnet balance check & P1 lifecycle/replay completion

- **Devnet transport resume check (`scripts/p0-devnet-transport.ts` + read-only cluster balance probe):**
  - Reloaded persisted signer `CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop`.
  - Devnet (`https://api.devnet.solana.com`, genesis `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`): `processed: 0`, `confirmed: 0`, `sigs: 0` (`STATUS: AWAITING_DEVNET_FUNDING`).
  - Testnet (`https://api.testnet.solana.com`): `processed: 5000000000`, `confirmed: 5000000000`, `sigs: 1` (5 SOL landed on testnet instead of devnet).
  - **Result:** No transfer submitted; devnet transport evidence remains **not complete** (did not switch target cluster to testnet).
- **P1 lifecycle & deterministic replay (`src/domain/strategy.ts`, `src/domain/replay.ts`, `tests/p1-replay-lifecycle.test.ts`):**
  - Command: `npm run typecheck` -> exit `0`; `npm test` (`tsx --test tests/*.test.ts`) -> `8` passed, `0` failed, `0` skipped.
  - Added tests `P1.6`–`P1.8`: `PROPOSED -> FUNDING -> ENTERING -> OPEN -> EXITING -> CLOSED` lifecycle guards (blocks `ABORTED` with exposure and `CLOSED` with unresolved orders or unapproved residual), independent hedge vs. margin policy evaluation, quote expiry (`QUOTE_EXPIRED`) + user instruction hash propagation, and multi-event deterministic replay (duplicate event dedup, partial fills with base-token fees, incomplete hedge, failed-tx fee, positive + negative funding, basis mark moves, ADL external perp reduction, cancel-race close, partial withdrawal) reconciling `capitalFlowAdjustedNetPnlQuoteAtomic === 1_745_000n` with `reconciliationDiscrepancyQuoteAtomic === 0n`.
  - **What this does NOT prove:** Deterministic replay fixtures only; no live venue execution, no devnet submission, and no browser-wallet flow.

## 2026-12-07 — Devnet transport proof completed & P1 service projection

- **Devnet transport evidence (`scripts/p0-devnet-transport.ts`):**
  - Cluster: Solana devnet (`https://api.devnet.solana.com`), genesis hash `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`.
  - Persisted test sender: `CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop` (before: `20,000,000,000` lamports; after: `19,998,995,000` lamports; delta `-1,005,000`).
  - Test recipient: `AWHEhdoeugcfcr4sNgxUTRoybVVrQM9bUBji41P1ZCEQ` (before: `0`; after: `1,000,000` lamports; delta `+1,000,000`).
  - Transaction signature: `5LvaYyhkgydC94DCL1Tub81Tgns2tya5XTZpEn3ZwTVw2su8DRRpvgbqG4B5Jwp34aVVNYCZTi3LeHeQftWiHe9S`.
  - Confirmation: `finalized` at slot `530420876`, `meta.err: null`, `meta.fee: 5000` lamports.
  - **What this does NOT prove:** Devnet transport/signing/submission/reconciliation only; does not establish browser-wallet signing (C09), Jupiter devnet swap, Phoenix perpetuals execution, or paired execution.
- **P1 service-boundary & UI projection (`src/domain/service.ts`, `tests/p1-service-projection.test.ts`):**
  - Command: `npm run typecheck` -> exit `0`; `npm test` (`tsx --test tests/*.test.ts`) -> `11` passed, `0` failed, `0` skipped.
  - Added tests `P1.9`–`P1.11`: HTTP `200` with `submitted: false` and `operation: null` on `BLOCKED`/`ABSTAIN` decisions, fail-closed `CAPABILITY_UNPROVEN` (`422`), `202` `RECONCILE_FIRST` on `UNKNOWN` outcomes, `409` idempotency payload mismatch, and `projectWithdrawalStatus()` keeping closed position separate from unpaid/partial withdrawal payout.
  - **What this does NOT prove:** Deterministic replay/service fixtures only; no live venue execution or browser UI.

## 2026-12-07 — P1 Gate Passed + Velocity/Raydium Devnet Qualification

- **P1 Acceptance Gate (`npm run typecheck` + `npm test`):**
  - Command: `tsc --noEmit` (exit `0`), `tsx --test tests/*.test.ts` -> **14 passed, 0 failed, 0 skipped**.
  - Added `tests/p1-gate-completeness.test.ts` (`P1.12`–`P1.14`): moving weighted-average entry across multiple fills (`D21`), `GAPPED`/`UNAVAILABLE` data & `UNPROVEN`/`EXPIRED`/`REVOKED`/`INSUFFICIENT` authority blocking, pre-exposure `ABORTED`, and dropped venue payout keeping `BLOCKED` with exact outstanding balance.
  - **What this does NOT prove:** Deterministic domain/replay fixtures only; no live venue execution or browser UI.
- **Velocity Devnet Qualification (`@velocity-exchange/sdk@0.27.0`, isolated in `.local/qualify-velocity-raydium/`):**
  - Program `vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P`: executable on Devnet (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`).
  - `SOL-PERP` (`FDejXbUrSy6zayBCL5xuk2SXLHZgr8ppfFTLcHbyJorY`) decoded via `VelocityCore.coder()`: `status: { Active: {} }`, `order_step_size: 100000`, `order_tick_size: 10`, `quote_spot_market_index: 0` (`dUSDT` `GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`, 6 decimals), `oracle: 2k3UHX6ehRFzx5fTVvbL6FwXhMjkucjJDL9MuVKLo8TV` (`PythLazer`, `amm_last_update_slot: 529054184` vs `current_slot: 530425507`).
  - **Blockers:** (1) Windows x64 Node lacks `@triton-one/yellowstone-grpc-napi-win32-x64-msvc`; browser ESM build rejects `VelocityClient` (`AnchorProvider is not supported`). (2) `<FAUCET_PROGRAM_ID>` for `dUSDT` is undocumented (`docs.velocity.exchange/developers/velocity-sdk/setup.md`), preventing `dUSDT` minting, deposit, `SOL-PERP` fill, and close/withdraw proofs.
- **Raydium Devnet Qualification (`@raydium-io/raydium-sdk-v2@0.2.88-alpha`, isolated):**
  - Programs verified executable on Devnet: `CLMM` (`DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH`), `CPMM` (`DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb`), `AMM_V4` (`DRaya7Kj3aMWQSy19kSjvmuwq9docCHofyP9kanQGaav`), `Router` (`DRaybByLpbUL57LJARs3j8BitTxVfzBg351EaMr5UTCd`).
  - `api-v3-devnet.raydium.io` returned `0` pools for `SOL/dUSDT` (`GqmEqYsy8EyvofDpmtFxK8zhYrgWgNokAtYoduQdL7v6`).
  - Forward & reverse CLMM swaps verified on `dwSOL/dUSDC` pool `FXAXqgjNK6JVzVV2frumKTEuxC8hTEUhVTJTRhMMwLmM` (`CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop`):
    - Forward (`0.001` SOL -> `dUSDC`): `4Q8JZ4URt2kn4Zah8vRAW9pNzaQycz9JJEqBHtVGM45VSerpPiaU2MvG2BHzGAnyqfDeqYvR2NqdMFNh8KS8Nypf` (`+145020` `dUSDC`).
    - Reverse (`290040` `dUSDC` -> `SOL`): `3PjT7VBERNpJL42DjYT8Gg3BJ8v6oGNv9h9xvTsNKFjiG26dJNvdD5ponG6Fym6AK2FmzySnGjNzhmVPFoTjRzJF` (`dUSDC` returned to `0`, SOL `19998215528` lamports).
  - **Route conclusion:** Velocity + Raydium Devnet paired route remains **BLOCKED** due to missing `dUSDT` faucet program ID, `0` Raydium `SOL/dUSDT` Devnet pools, and Windows `yellowstone-grpc` NAPI gap.

## 2026-12-07 — Raydium Devnet Reconciliation Correction (Task 2)

- **Clarification of `145020` vs `290040` `dUSDC` (`USDCoctVLVnvTXBEuP9s8hntucdJokbo17RwHuNXemT`):**
  - `probe-raydium-swap.mjs` ran twice against `CVVia2Y8eBhwgq3GPszxJereX8VUBuTraPQhze9x9qop`:
    1. `run1_fwd` (`25KSZcHttqMAf9mydUagvqheRJ7dU7EHWAukd6ryT4e9qqKFZyywUfezHBaqwJXAM8ND4wcc1w5MaN1jR73tQ1GK`, slot `530425896`): `ownerPreSol: 19,998,995,000` -> `ownerPostSol: 19,997,235,525` (`-1,759,475` = `-1,000,000` WSOL swap input `- 5,000` tx fee `- 754,475` account initialization rent); `dUSDC`: `0` -> `145,020`. `run1_rev` failed pre-submit (`user do not have token account` cached in SDK).
    2. `run2_fwd` (`4Q8JZ4URt2kn4Zah8vRAW9pNzaQycz9JJEqBHtVGM45VSerpPiaU2MvG2BHzGAnyqfDeqYvR2NqdMFNh8KS8Nypf`, slot `530425979`): `ownerPreSol: 19,997,235,525` -> `ownerPostSol: 19,996,230,525` (`-1,005,000` = `-1,000,000` WSOL swap input `- 5,000` tx fee); `dUSDC`: `145,020` -> `290,040`.
    3. `run2_rev` (`3PjT7VBERNpJL42DjYT8Gg3BJ8v6oGNv9h9xvTsNKFjiG26dJNvdD5ponG6Fym6AK2FmzySnGjNzhmVPFoTjRzJF`, slot `530425986`): consumed cumulative `290,040` `dUSDC` (`290,040` -> `0`); `ownerPreSol: 19,996,230,525` -> `ownerPostSol: 19,998,215,528` (`+1,985,003` = `+1,990,003` unwrapped WSOL output `- 5,000` tx fee).
  - **Net across all 3 txs:** `-779,472` lamports (`-15,000` tx fees, `-9,997` AMM spread/swap fees on `2,000,000 -> 1,990,003` SOL, `-754,475` rent). Round-trip swap mechanics on `dwSOL/dUSDC` CLMM (`FXAXqgjNK6JVzVV2frumKTEuxC8hTEUhVTJTRhMMwLmM`) are reconciled to the exact lamport; `SOL/dUSDT` remains blocked (`0` pools).

## 2026-12-07 — Clean Checkout, Phoenix WSL2 LiteSVM, and Surfpool Qualification

- **Clean Checkout Verification (Task 1):**
  - Commit `361b18f` (`git clone d:\Dev\VIDA <scratch>/clean-checkout`): `npm ci --no-audit --no-fund` (`added 60 packages`), `npm run typecheck` (exit `0`), `npm test` (`14 passed, 0 failed, 0 skipped`).
- **Phoenix WSL2 LiteSVM Execution (Task 3, `Ellipsis-Labs/rise-public` @ `eee611d22791bf56f88d9ec23f83815f387658fe`, WSL2 Ubuntu 24.04.2 LTS, `bun 1.4.5`):**
  - Verified SHA-256 in WSL2: `phoenix_eternal.so` (`de072ffb995179fc20629f9eed1537ae43e02521edc0cba3d4c724d2409f4698`), `phoenix_ember_program.so` (`cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0`).
  - `RISE_SDK_LOCALNET_REQUIRE_PROGRAMS=1` results:
    - `tests/sdk-localnet-fixture.test.ts`: **8 passed, 0 failed**.
    - `tests/sdk-localnet-vm.test.ts`: **2 passed** (`loads locally built programs...`, `builds and executes SDK deposit and withdraw instructions`), **2 failed** (Flight tests missing `RISE_SDK_LOCALNET_FLIGHT_SO`).
    - `tests/sdk-localnet-flows.test.ts`: **21 passed, 1 failed** (`executes Hawkeye view functions...` missing `RISE_SDK_LOCALNET_HAWKEYE_SO`). Core deposit, subaccount, market/limit order, stop-loss, close, cancel, 150-slot cooldown, and withdraw flows passed in LiteSVM using `default-localnet.json` fixture setup.
- **Surfpool 1.9.0 Qualification (Task 4, `http://127.0.0.1:8899` mainnet-beta fork `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`):**
  - Local-only ephemeral signer `EjWvL1AN875nZgMobc66B1RjDCgrWdwXnsQNzZFF1pxL`, seeded with `2,000,000,000` lamports via Surfpool `requestAirdrop`.
  - **Jupiter Swap V2 `/build` (`SOL <-> USDC`):**
    - Forward (`0.01` SOL -> `USDC`): confirmed slot `478547716`, tx `56fX9jfjw9t7KRyyzYLP6rub5hhokbVhhsTCqCKRrnZK48ReWReEnnwwHvHndum4jkP2w3wXnc5NZzgkDZMxUo7C`, `usdcReceived: 626444` (`expectedOut: 626444`).
    - Reverse (`626444` `USDC` -> `SOL`): confirmed slot `478547719`, tx `4J2CYTJGyH3AKmZnvWFSvaYFQaHHCcqLKTLLdQtQgGxoftYsvofWsirpLswadRNoXtbWjMAGgQCo1QRYjqvjVSBc`, `usdcAfter: 0`, `solAfter: 1998493124` (`netSolDelta: -1506876`).
  - **Phoenix Perps on unmodified mainnet-fork:** `GlobalConfig` (`2zskx2...qtUZ`), `SOL` market (`71Si24...SsC2`, `1,185,216` bytes), and `SOL` spline (`EVhkqu...KEqM`, `10,800` bytes) exist on Surfpool, **but** `buildRegisterIxs` requires external Phoenix backend co-signer `EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z` and spline updates require `oracleAuthority` `8wTcJd...CMidR` (`spotPriceStaleThreshold: 50` slots).
  - **What this does NOT prove:** Local Surfpool / LiteSVM execution is not deployed Devnet or mainnet execution; paired spot+perp execution remains unqualified.

## 2026-12-07 — P1 Defect Fixes (19/19) & P2 Local Surfpool Vertical Slice

- **Targeted P1 Fixes (`src/domain/{types,coordinator,strategy,replay,service}.ts`, `tests/p1-defects-regression.test.ts`):**
  - Command: `npm run typecheck` (exit `0`), `npm test` (`tsx --test tests/*.test.ts`) -> **19 passed, 0 failed, 0 skipped** (14 original tests preserved + `P1.15`–`P1.19` regression tests for aggregate reservation integrity, operation-specific `EXIT_PAIR`/`WITHDRAW` rules, `+10/-10` hedged-not-closed invariant, canonical scoped economic event deduplication, and `LIVE_OR_TESTNET` rejection of `SIMULATED` + unconfirmed `SUCCEEDED`).
- **Controlled Local Surfpool Environment (`scripts/local-surfpool-init.ts` on Surfpool `1.9.0`, `http://127.0.0.1:8899`):**
  - Program artifacts verified locally: `phoenix_eternal.so` (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, sha256 `de072ffb995179fc20629f9eed1537ae43e02521edc0cba3d4c724d2409f4698`), `phoenix_ember_program.so` (`EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`, sha256 `cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0`), `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`.
  - Modified cloned mainnet accounts (via `surfnet_setAccount` `lamports: 1`, SystemProgram owner) before replaying `@ellipsis-labs/rise@0.13.0` `default-localnet.json` setup: `globalConfig` (`2zskx2...`), `globalTraderIndex[0]` (`HCrPXL...`), `activeTraderBuffer[0]` (`2U32rS...`), `emberState` (`6ur7v6...`), `emberVault` (`FKcEb4...`).
  - Localnet fixture signers/markets/collateral initialized cleanly (`SOL` orderbook `CByKdU5zCv8Z6Wf99nv7AbfXiLk1fCptyhAkq7cTJgAD`, `spline` `4NQqRHeBdLx9rcyNUoAfHkFmpk28JDNcAEmdMiTviYsn`, `fakeUsdc` `CN3tY5cGA7CwgEZsgdTW7FaLXkK9NkdtDbb9ix6U11vT`, `phoenixCollateral` `3Jht9GbHnD4q4jdMuLs9Z4dBBwCkLjugrEBVh8SE2Bfz`, `taker0` `7isfNV...QpVKX`).
- **P2 Local Vertical Slice (`5e38248` — SUPERSEDED / CORRECTED BELOW):**
  - Prior `5e38248` local slice (`3UYB5X...`, `5kfdiP...`, `kg8Aus...`, `7G4teT...`) incorrectly sold SOL -> USDC on entry, assigned synthetic spot/hedge state instead of reading real fills, marked `reconcileTerminal('SUCCEEDED')` prematurely, and did not verify 150-slot withdrawal or browser-wallet rejection. Corrected immediately in the following entry.
  - **What this does NOT prove:** Local Surfpool simulation/fixture execution is NOT deployed Devnet or mainnet execution, and `5e38248` did not prove paired funding strategy entry/exit or withdrawal payout.

## 2026-12-07 — Corrected P2 Funding Strategy, Execution Truthfulness, Withdrawal Cooldown & Browser Wallet Handoff

- **Strategy & Adapter Corrections (`src/domain/{types,coordinator,service}.ts`, `src/adapters/{rpc,jupiter-spot,phoenix-perp}.ts`, `src/wallet/wallet-handoff.ts`, `src/execution/p2-local-slice.ts`):**
  - Enforces `ENTRY_BUY_SOL` (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` USDC -> `So11111111111111111111111111111111111111112` WSOL) on entry and `EXIT_SELL_SOL` (`WSOL -> USDC`) on exit (`assertSpotDirection`). Local Surfpool `/swap/v2/build` restricts routes via `dexes=Raydium%20CLMM,Meteora%20DLMM&onlyDirectRoutes=true` to avoid forked prop-AMM slot-age checks (`0x25`) and multi-hop Whirlpool tick-array drift (`#6023`).
  - Separates `extractSpotFillFromReceipt` swap SOL output (`walletDelta + fee + netRentLocked`) from tx fees, rent, and existing wallet SOL; sizes Phoenix short strictly from actual swap SOL floored to `0.01 SOL` lots (`PHOENIX_SOL_LOT_SIZE_ATOMS = 10_000_000n`); enforces `OrderFlags.ReduceOnly` on perp exit (`REDUCE_ONLY_NO_POSITION` / `REDUCE_ONLY_WRONG_SIDE`).
  - `StrategyApplicationService` fails closed on missing authoritative account state (`422 AUTHORITATIVE_STATE_MISSING`), rejects `ownerId` mismatch (`403 OWNER_MISMATCH`), resolves trusted capability registry by `routeId`, blocks `DELEGATED` when `automationState !== 'ENABLED'` (`DELEGATED_BLOCKED_WHILE_PAUSED`) and on `WITHDRAW` (`DELEGATED_CANNOT_WITHDRAW`), tracks per-leg `spotTxSignature`/`perpTxSignature` prior to broadcast, keeps confirmed un-reconciled ops in `CONFIRMED_RECONCILING`, and blocks `reconcileTerminal('SUCCEEDED')` if a paired leg is unconfirmed or `postconditionsVerified === false`.
- **Corrected Surfpool Vertical Slice + 150-slot Phoenix Withdrawal (`npx tsx scripts/p2-local-vertical-slice.ts` on Surfpool `1.9.0`, `http://127.0.0.1:8899`):**
  - Actor: `taker0` (`7isfNVgkf2Wz22DRuB1Yipdk7pLz3wVG8vroJCCQpVKX`, Phoenix `Trader` `GHkq1eHeZGi96RmGPZ23e3BDEcdfpPzsPwpYdm17SWgc`).
  - Distinct balances before/after:
    - Unrelated wallet SOL: `10,321,536,096` -> `10,321,501,584` lamports (`-34,512` lamports tx fees only; unrelated wallet SOL untouched).
    - Jupiter USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`): `10,000,000` -> `0` (entry) -> `9,966,436` (post-exit).
    - Phoenix collateral `fakeUsdc` (`CN3tY5cGA7CwgEZsgdTW7FaLXkK9NkdtDbb9ix6U11vT`): `15,000,002,000,000` before -> `15,000,002,000,000` after `1,000,000` deposit + cooldown withdraw.
  - Entry (`op_1`):
    - `spotEnterSig`: `3t1quUfxRLR2gq14So9XLs5kGoBPD2k7L5qUZkhKNebuscgAxE1Mf8otcZsTPP2UBKiCZsdKFgNeDQ7jhA1g3Un3` (`feeLamports: 14422`, `netRentLockedLamports: 0`, `actualPurchasedSpotSolLamports: 161,103,243`).
    - `perpEnterSig`: `4FLQ5nXua7cXyB1z5FUcc6AbN7xC3QC5apmP4xYcSMboHZb7P32rbfVHprdu8YUCCzPbM2AJ8XxX2rgepvQh9yFX` (`perpShortSizedLots: 16`, decoded `openPerpBaseLots: -16`, `openPerpBaseAtoms: -160,000,000`, exact `openResidualBaseAtoms: 1,103,243`, reconciled `openHedgePolicyState: WITHIN_POLICY`).
  - Exit (`op_2`, executed under `PAUSED_OWNER` + `-10` bps funding):
    - `perpExitSig` (`OrderFlags.ReduceOnly` `Side.Bid`): `4vL2EBSTQ8rNL2CiFFrgLJ9UeGKBxsfKHBQnpjBzhfGv1wF3gp845m4npSkNiSzCCuzKZj2dxvAXtipXae1Zqm3b`.
    - `spotExitSig` (sold ONLY attributed `161,103,243` lamports): `42VVATurquruUkqcX6QCmkaYkfMmDXjc28Ci87YxcqUaXSmyNhsiuqze2PFMy9tiWs4qQ7TCG3bFxAFF14tHesxi`.
    - Post-exit reconciliation: `finalAttributedSpotAtoms: 0`, `finalPerpBaseLots: 0`, `finalLifecycle: CLOSED`.
  - Withdrawal (`wd_op_2`, separate from `CLOSED`):
    - Early withdraw after fresh `1,000,000` deposit rejected by Phoenix cooldown (`earlyWithdrawRejected: true`).
    - Advanced Surfpool by `155` slots (`surfnet_timeTravel` past `PHOENIX_WITHDRAW_COOLDOWN_SLOTS = 150n`), then `withdrawCollateral` confirmed (`withdrawCooldownTxSig`: `5uKvwQshAqnDFs3cAmkeMzLh6j7v7MGp252nWNr62yiF3iDma9ZSC9VtdEtH2p9AVt4EscTmZAPnKNDCThFF72nh`, `withdrawDeliveredFakeUsdcAtomic: 1,000,000`, `withdrawalStage: PAID`).
- **Verification Test Suites After Final Edit:**
  - `npm run typecheck`: `tsc --noEmit` -> exit `0`.
  - `npm test` (`tsx --test tests/*.test.ts`): **26 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19` preserved + `P2.1`–`P2.7` offline execution/service/wallet-handoff regression suite).
  - `npm run test:surfpool` (`tsx --test scripts/p2-surfpool-integration.test.ts`): **3 passed, 0 failed, 0 skipped** against Surfpool `1.9.0` (`S2.1` full entry/exit/withdrawal slice, `S2.2` real Phoenix flat `reduceOnly` rejection, `S2.3` live spot swap followed by wallet rejection on perp leg leaving `UNRESOLVED_UNKNOWN_EXPOSURE` + held reservation + blind retry blocked).
- **What this does NOT prove:** All Surfpool proofs run under `ISOLATED_SIMULATION` (`SIMULATED`) using local Phoenix fixture authorities and Surfpool cheatcodes (`surfnet_setAccount`, `surfnet_setTokenAccount`, `surfnet_timeTravel`). Deployed Devnet/Testnet P0/P2 gates remain **BLOCKED**; live browser-extension DOM signing (`window.solana`) and public mainnet execution are NOT tested or authorized.

## 2026-12-07 — Scoped P3 Local Trade Application, Execution Hardening, Non-Fixture Onboarding & Complete Strategy Withdrawal

- **Execution Safety & SQLite Persistence (`src/domain/{types,coordinator,service}.ts`, `src/adapters/solana-tx-verify.ts`, `src/persistence/sqlite-store.ts`):**
  - Tightened `reconcileTerminal` to reject missing `postconditionsVerified`, prevent paired operations from bypassing spot+perp leg confirmations/signatures/receipts, block `CANCELED` with settled/in-flight legs, and hold `reservedQuoteAtomic` when `FAILED` has settled partial effects.
  - Removed `routeCapabilityStatus` and `decisionInput.policy` fallbacks from `StrategyApplicationService`; added `revalidateBeforeExecution` and `verifyAndRecordSignedLeg` (`verifySignedTransactionAgainstPrepared` checks identical unsigned message bytes, canonical `getSignatureFromTransaction`, and Ed25519 signature).
  - Implemented `VidaSqliteStore` over Node `v24.15.0` `node:sqlite` (`WAL` mode + `BEGIN IMMEDIATE`), tested across process restarts in `P2.12` and `S2.4`.
- **Non-Fixture Phoenix Onboarding, Pinned Web Stack & Complete Strategy Withdrawal (`src/adapters/{phoenix-perp,jupiter-spot,rpc}.ts`, `src/runtime/trade-service.ts`, `src/wallet/browser-wallet-standard.ts`, `app/`, `components/trade-terminal.tsx`):**
  - Installed pinned stack (`package-lock.json`): `next@15.5.12`, `react@19.3.1`, `react-dom@19.3.1`, `tailwindcss@4.3.5`, `@tailwindcss/postcss@4.3.5`, `lucide-react@1.88.0`, `clsx@2.1.1`, `tailwind-merge@3.7.3`, `class-variance-authority@0.7.1`, `@wallet-standard/app@1.1.1`, `@solana/wallet-standard-features@1.5.0`, `@playwright/test@1.65.2`.
  - Verified on Surfpool that fixture admin (`CFupop...`) performs only admin-gated `RegisterTrader` + `SetTraderCapabilitiesDelegated`, while non-fixture user wallets sign unsigned `feePayer === owner` transactions (`deposit`, `spot`, `perp`, `ReduceOnly` exit, `recovery_spot`, `withdraw`).
  - Surfpool swap routing uses `dexes=Raydium&onlyDirectRoutes=true` (constant-product AMM v4) + ATA fast-path + Jupiter `429` retry to avoid CLMM tick-array drift (`#6024`) on forked Surfpool slots.
  - Complete strategy collateral withdrawal withdraws attributable remaining Phoenix collateral (`quoteLotCollateral`) after 150-slot cooldown and reconciles opening allocation, spot entry/exit proceeds, perp collateral before/after, fees, remaining obligations, verified payout signature, and explicit `INCOMPLETE_LOCAL_FIXTURE` funding/valuation flags (`CLOSED` != `PAID`).
- **Verification Results:**
  - `npm run typecheck`: `tsc --noEmit` -> **exit 0**.
  - `npm test`: **31 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19` preserved + `P2.1`–`P2.12`).
  - `npm run build`: Next.js `15.5.12` production build + 7 App Router API handlers -> **exit 0**.
  - `npm run test:surfpool`: **4 passed, 0 failed, 0 skipped** (`S2.1`–`S2.4`, including non-fixture wallet full strategy entry, close, cooldown rejection, Surfpool slot advance, full collateral payout, and SQLite restart recovery).
  - `npm run test:e2e`: **1 passed (19.2s)** in Chromium (`tests/e2e/trade-ui.spec.ts` using instrumented WebCrypto Ed25519 Wallet Standard signer covering `BLOCKED`, `ABSTAIN`, wallet rejection + `page.reload()` SQLite recovery, mobile `390x844` responsiveness, full Trade entry/exit/cooldown/withdrawal settlement receipt).
  - Antigravity `browser` subagent checked `http://127.0.0.1:3000`: verified `LOCAL TEST ENVIRONMENT` / `CAPABILITY: SIMULATED` / `DEPLOYED P0/P2: BLOCKED`, live Phoenix orderbook (`$149.5 / $150.5`, `8920` depth lots, `UNAVAILABLE_LOCAL_FIXTURE` funding), honest `No Solana browser wallet extension detected` prompt, zero console errors, and mobile layout containment (`390x844`).
- **What this does NOT prove:** Local Surfpool simulation, fixture tokens/authorities, and instrumented headless WebCrypto signing do NOT prove deployed Devnet/mainnet execution (`P0`/`P2` deployed gates remain **BLOCKED**) or live third-party browser extension (`Phantom`/`Solflare`) signing (`C09` stays `SIMULATED`).

## 2026-12-07 — P3 Review Fixes: Collateral Attribution, Safe Process-Restart Recovery, Wallet Challenge Auth, Partial Close/Withdraw & Phantom Probe

- **Collateral Attribution & Single-Strategy Isolation (`src/domain/types.ts`, `src/persistence/sqlite-store.ts`, `src/runtime/trade-service.ts`):**
  - Separated `plannedPerpCollateralAtomic`, `contributedPerpCollateralAtomic` (initialized to `0n`), `unrelatedVenueCollateralBeforeAtomic`, `withdrawnStrategyCollateralAtomic`, `attributableRemainingCollateralAtomic`, and `realizedPerpPnlAtomic`.
  - Wrapped deposit/spot/perp/recovery/withdraw settlements in nested-safe SQLite savepoint transactions with `ledger_events` deduplication so a `15 fakeUsdc` deposit records exactly `15,000,000` (not `30,000,000`) and retries do not double-count (`P3.1`, `S2.4`, `S2.5`).
  - Enforced single active strategy per trader account (`409 ACTIVE_STRATEGY_ISOLATION_REQUIRED`) and capped withdrawals strictly at attributable collateral, protecting pre-existing `20 fakeUsdc` unrelated collateral (`P3.2`, `S2.5`).
- **Safe Recovery & Process-Restart Reconciliation (`src/domain/coordinator.ts`, `src/adapters/rpc.ts`, `src/runtime/trade-service.ts`, `app/api/operations/reconcile/route.ts`):**
  - Classified `WALLET_REJECTED_PRE_SUBMIT`, `CONFIRMED_TX_FAILURE`, `UNKNOWN_TX_OUTCOME`, and `PARTIAL_EXECUTION`.
  - Blocked spot unwind and replacement perp submission (`409 RECONCILIATION_REQUIRED_BEFORE_RECOVERY`) while any leg is `SUBMITTED`/`OBSERVED`/`UNKNOWN`, across real child-process restarts, until `reconcileInflightOperation` inspects `getSignatureStatuses` / `getBlockHeight` and settles idempotently (`P3.3`, `S2.6`).
- **Wallet-Signed Auth & Strict Action Binding (`src/runtime/auth.ts`, `app/api/auth/*`, `app/api/**`, `src/wallet/browser-wallet-standard.ts`):**
  - Implemented `solana:signMessage` Ed25519 challenge issuance (`5 min` TTL, single-use nonce) and `HttpOnly; SameSite=Strict` `vida_session` / Bearer verification. All mutation routes (`/api/preview`, `/api/operations/*`, `/api/local-setup`) ignore unauthenticated `userAddress` claims and enforce `401`/`403` + persisted `prepared_action_bindings` + `policyVersion` checks (`P3.4`).
- **Partial Close/Withdrawal & Preview (`components/trade-terminal.tsx`, `src/runtime/trade-service.ts`):**
  - Added preview capital allocation, SOL reserve check, live Phoenix taker fee/basis/gas disclosures, 50%/100% partial & full close (`EXIT_PAIR`), and `EXACT_NET` partial / `ALL` full withdrawal tracking (`S2.5`, Playwright E2E).
- **Phantom v26.44.0 Local Probe (`C:\Users\rajdi\AppData\Local\Google\Chrome\User Data\Default\Extensions\bfnaelmomeimhlpmgjnjophhpkkoljpa\26.44.0_0`):**
  - Loaded unpacked extension in an isolated temp `--user-data-dir` (user `Default` profile untouched): verified `window.phantom.solana` (`isPhantom: true`) and disposable recovery-phrase wallet creation (`Account 1`). `Developer Settings` showed `Testnet Mode`, `Enable Copy Transaction`, and `Auto-Confirm on localhost`, with no user-editable custom `http://127.0.0.1:8899` RPC input and no headless popup signing, so `C09` remains `SIMULATED`.
- **Verification Commands After Final Code Edits:**
  - `npm run typecheck`: `tsc --noEmit` -> **exit 0**.
  - `npm test`: **35 passed, 0 failed, 0 skipped** (`tests/*.test.ts`: `P1.1`–`P1.19`, `P2.1`–`P2.12`, `P3.1`–`P3.4`).
  - `npm run build`: Next.js `15.5.12` production build + 10 App Router API routes -> **exit 0**.
  - `npm run test:surfpool`: **6 passed, 0 failed, 0 skipped** (`S2.1`–`S2.6`, including `S2.5` unrelated collateral + 50% partial close + full close + partial/full withdrawal and `S2.6` real child-process restart timeout reconciliation).
  - `npm run test:e2e`: **1 passed (23.0s)** (`tests/e2e/trade-ui.spec.ts` covering Ed25519 challenge `AUTH VERIFIED`, preview capital allocation, `15.00` confirmed collateral, rejection recovery, desktop `1440x900` & mobile `390x844` zero-overflow check, 50%/100% close, and partial `EXACT_NET` + final `ALL` withdrawal).
- **What this does NOT prove:** All local Surfpool, fixture `fakeUsdc`, and instrumented WebCrypto tests remain `SIMULATED`; deployed Devnet/Testnet P0/P2 gates stay **BLOCKED** and `C09` real third-party extension signing against local Surfpool remains `SIMULATED`.

## 2026-12-07 — P3 Execution-Integrity Freeze & P4 Handoff (`P3.5`–`P3.9`, `S2.7`–`S2.8`, `docs/P4_HANDOFF.md`)

- **Exactly-Once Execution & Crash-Safe Atomic Settlement (`src/domain/{types,coordinator,service}.ts`, `src/persistence/sqlite-store.ts`, `src/runtime/trade-service.ts`):**
  - Added per-account FIFO async mutex (`withAccountLock`), immutable `leg_attempts` lifecycle persistence, confirmed-leg re-prepare blocks (`LEG_ALREADY_CONFIRMED`), strict multi-leg ordering (`DEPOSIT_REQUIRED_BEFORE_SPOT`, `PERP_REQUIRES_CONFIRMED_SPOT_FIRST`, `PERP_CLOSE_REQUIRED_BEFORE_SPOT_EXIT`), and cumulative partial exit/withdrawal entitlement caps (`PENDING_EXIT_OPERATION_EXISTS`, `EXCEEDS_REMAINING_WITHDRAWAL_ENTITLEMENT`).
  - Consolidated `settleConfirmedDeposit`, `settleConfirmedSpot`, `settleConfirmedPerp`, `settleConfirmedRecoverySpot`, and `settleConfirmedWithdraw` into single `runAtomicStoreMutation` SQLite transactions (`reloadFromStore()` on rollback); added `PreflightSimulationError` in `src/adapters/rpc.ts` to separate pre-broadcast simulation failures (such as Phoenix 150-slot withdrawal cooldown `-32002`) from post-broadcast `UNKNOWN_TX_OUTCOME` timeouts, plus superseded cooldown-retry cancellation on re-authorization.
  - Verified abrupt `process.exit(137)` at `VIDA_TEST_CRASH_POINT=BEFORE_SETTLE_COMMIT` in both offline (`P3.6`) and live Surfpool child-process execution (`S2.7`): SQLite rolls back uncommitted writes with zero orphaned receipts/ledger events, and `reconcileInflightOperation` (`getSignatureStatuses`, `getRecentSignaturesForAddress`, live Trader state vs pre-tx snapshots) settles cleanly once after restart.
- **Price Bounds, Postconditions, External Drift & Auth Boundaries (`src/adapters/phoenix-perp.ts`, `src/wallet/browser-wallet-standard.ts`, `app/api/state/route.ts`, `components/trade-terminal.tsx`):**
  - Replaced wide/hardcoded perp bounds with `computeConservativePerpPriceBound` over live Phoenix orderbook ticks and verified tick round-trip (`expectedPriceInTicks`); blocked missing books, slippage escalation (`SLIPPAGE_EXCEEDS_AUTHORIZED_BOUND`), adverse market ticks (`ADVERSE_MARKET_PRICE_OUTSIDE_BOUND`), and degraded refreshed swap quotes (`REFRESHED_QUOTE_OUTSIDE_APPROVED_BOUND`).
  - Enforced `ENTER_PAIR` postconditions (positive spot, exact rounded short lots, `< 1` lot hedge residual, zero unresolved orders, collateral present), preserved `marginPolicyState === 'UNKNOWN'` when venue margin schedule is missing, blocked open-position withdrawals, and preserved negative oversold spot discrepancies (`ACCOUNTING_DISCREPANCY_OVERSOLD_SPOT`, never clamped to `0n`).
  - Blocked `ENTER_PAIR` with pre-existing unrelated Phoenix perp positions/orders (`UNRELATED_PERP_POSITION_EXISTS`), detected external `+10 fakeUsdc` collateral deposits (`PAUSED_RECONCILIATION`, revision bump, excluded from PnL & withdrawals in `P3.9` and live Surfpool `S2.8`), removed `devnet`/`mainnet` fallback in `connectStandardWallet` (`UNSUPPORTED_LOCALNET_CHAIN`), and gated private `?wallet=` queries on `/api/state` with `401`/`403` and empty unauthenticated private arrays (`trade-ui.spec.ts`).
- **Verification Commands After Final Code Edits:**
  - `npm run typecheck`: `tsc --noEmit` -> **exit 0**.
  - `npm test`: **40 passed, 0 failed, 0 skipped** (`P1.1`–`P1.19`, `P2.1`–`P2.12`, `P3.1`–`P3.9`).
  - `npm run build`: Next.js `15.5.12` production build + 10 App Router API routes -> **exit 0**.
  - `npm run test:e2e`: **1 passed (34.4s)** (`tests/e2e/trade-ui.spec.ts`, including `/api/state` `200`/`401`/`403` auth boundaries, cooldown rejection, partial/full close & withdrawal, desktop+mobile layout).
  - `npm run test:surfpool`: **8 passed, 0 failed, 0 skipped** (`S2.1`–`S2.8` against Surfpool `1.9.0`).
- **Handoff & Non-Claims (`docs/P4_HANDOFF.md`):**
  - Defined P4 custody/delegate proof requirements and on-chain vs service-only enforcement table. Local P3 Trade is frozen; deployed P0/P2 gates remain **BLOCKED**, Rust/Anchor toolchain is not yet qualified, and `C09` remains **SIMULATED**.

## 2026-12-07 — P4.1 Managed Account Authority Qualification & Minimal Non-Pooled Program (`programs/vida_managed`)

- **WSL2 Ubuntu `24.04.2 LTS` Toolchain Qualification (`rust-toolchain.toml`, `Cargo.toml`, `Cargo.lock`):**
  - Pinned `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`, `solana-cli 4.4.2 (src:1def29ed; feat:9fd5a0b5, client:Agave)`, and `cargo-build-sbf 4.5.0` (platform-tools `v1.57`) alongside `surfpool 1.9.0`; compiled and executed minimal SBF probe (`BmQvFag...`, `Ping` tx `676nR2x...`).
  - Kept frozen TypeScript lockfile (`@solana/kit@8.6.0`, `@ellipsis-labs/rise@0.13.0`, `package-lock.json`) unmodified (added `"test:p4"` script alias only) and selected native `solana-program =2.2.1` + `borsh =1.5.7` instead of installing Anchor CLI/`avm`.
- **Managed Venue Authority Proofs on Surfpool (`127.0.0.1:8899`):**
  - **Spot ATA Custody:** `Custody PDA` (`FAMBNAZ...`) owns SPL ATAs for USDC, WSOL, `fakeUsdc`, and canonical collateral.
  - **Phoenix PDA Authority & Native Delegation:** `RegisterTrader` accepts `Custody PDA` as `Trader.authority` (`Cue4QX3...`), while capability activation (`SetTraderCapabilitiesDelegated`) remains localnet fixture-admin-gated; CPI proofs confirmed `DepositFunds`, SOL-PERP `SHORT`, `ReduceOnly` close, and `WithdrawFunds` (`fakeUsdcAfter=20000000n`). Native `DelegateTrader` (`positionAuthority`) permitted `PlaceMarketOrder` while rejecting non-`authority` `WithdrawFunds`, proving `DelegateTrader` alone cannot enforce pause/expiry/policy bounds or Jupiter spot custody on-chain.
  - **Jupiter Swap V2 CPI:** Confirmed `/swap/v2/build` CPI via PDA custody (`2KNcVR...`), noting `wrapAndUnwrapSol=false` is required so output stays inside `custody_wsol_ata` for on-chain balance-delta verification.
- **Minimal Managed Program & TypeScript Client (`programs/vida_managed/src/*`, `src/managed/*`, `scripts/p4-managed-program.test.ts`):**
  - Implemented `AccountConfig` (`["vida_account", owner]`, `349` bytes) and non-pooled `Custody PDA` (`["vida_custody", owner]`), owner-only external withdrawal (`OwnerWithdrawSpl`), `SetPaused`, `SetKeeper`, `UpdatePolicy`, CPI allowlists (`EMBERpYNE...`, `EtrnLzgbS...`, `JUP6LkbZb...`), perp tick/notional bounds, swap `min_out_amount` delta enforcement, and monotonic `next_auth_nonce` replay protection (`vida_managed.so`, `132K`).
  - Direct Surfpool SBF execution (`npm run test:p4`) verified full positive lifecycle (including paused-keeper unilateral owner `ReduceOnly` close -> Jupiter WSOL->USDC swap -> 160-slot travel -> Phoenix collateral withdrawal to custody ATA -> `OwnerWithdrawSpl` back to owner wallet) AND all 11 adverse rejections: cross-owner (`6004`), unauthorized keeper withdrawal (`6004`), wrong payout destination (`6017`), unapproved mint/ATA (`6015`), expired/revoked keeper (`6006`/`6004`), stale `policy_version`/`account_revision` (`6007`/`6008`), replayed nonce (`6009`), amount limit (`6010`), unauthorized CPI target (`6014`), price/min-out bound violation (`6012`/`6013`), and paused keeper block (`6005`).
- **Verification Commands After Final Source Edits:**
  - `cargo test -p vida_managed`: **3 passed, 0 failed** (`pack_roundtrip_and_order_bytes`, `perp_price_and_amount_bounds`, `keeper_delegation_guards_and_owner_override`).
  - `cargo build-sbf`: **exit 0** (`target/deploy/vida_managed.so`, `132K`).
  - `npm run test:p4`: **1 passed, 0 failed, 0 skipped** (`scripts/p4-managed-program.test.ts` on Surfpool `1.9.0`).
  - `npm run test:surfpool`: **8 passed, 0 failed, 0 skipped** (`S2.1`–`S2.8` on Surfpool `1.9.0`).
  - `npm run typecheck`: **exit 0**; `npm test`: **40 passed, 0 failed, 0 skipped**; `npm run build`: **exit 0** (`next@15.5.12`).
- **What This Does NOT Claim:** Surfpool simulation, local fixture admin onboarding (`SetTraderCapabilitiesDelegated`), local deployer upgrade authority, and synthetic `fakeUsdc` remain local `SIMULATED` controls. Deployed Devnet/Testnet P0/P2 gates stay **BLOCKED**, `C09` remains **SIMULATED**, and P4.2 off-chain keeper runtime integration + Jupiter refreshed-quote `min_out_amount` / external delta classification / multi-process locking remain open per `docs/P4_HANDOFF.md`.

## 2026-12-07 — P4 Authority Completion, P5 Managed Lifecycle & P6 Hyperliquid Parity

- **P4 Finalization (`src/managed/vida-managed-authority.ts`, `tests/p4-managed-authority.test.ts`):**
  - Implemented `bindJupiterQuoteToManagedSwap` / `buildExecuteJupiterSwapFromQuoteIx`, zero-keeper `buildOwnerUnilateralRecoveryPlan`, and `describeManagedTrustModel` distinguishing `PROGRAM_ENFORCED`, `VENUE_ENFORCED`, and `SERVICE_ONLY` controls (`P4.10`–`P4.12`).
- **P5 Complete Managed Lifecycle (`src/managed/{vida-managed-types,vida-managed-service,vida-managed-runtime}.ts`, `src/persistence/sqlite-store.ts`, `app/api/managed/*`, `components/managed-dashboard.tsx`, `tests/p5-managed-lifecycle.test.ts`):**
  - Added isolated SQLite Managed tables (`managed_accounts`, `managed_operations`, `managed_withdrawals`, `managed_events`, `managed_keeper_leases`), durable multi-worker lease locking, cost-aware `IDLE`/`HOLD`/`ENTER_PAIR`/`UNWIND_FOR_WITHDRAWAL`/`BLOCKED_STALE_DATA` decisions, process-restart recovery on `UNKNOWN_OUTCOME` keeper steps, owner pause/revocation without closing open perp lots, external deposit reconciliation pausing automation (`PAUSED_EXTERNAL_CHANGE`), and 6-stage owner withdrawal tracking (`P5.1`–`P5.5`).
- **P6 Hyperliquid Route Parity (`src/adapters/hyperliquid.ts`, `app/api/hyperliquid/route.ts`, `components/hyperliquid-parity-panel.tsx`, `tests/p6-hyperliquid-parity.test.ts`):**
  - Verified live HTTP 200 reachability of `https://api.hyperliquid-testnet.xyz/info` and `https://api.hyperliquid.xyz/info` (`metaAndAssetCtxs`, `spotMetaAndAssetCtxs`, `clearinghouseState`, `spotClearinghouseState`, `userAbstraction`, `extraAgents`, `openOrders`) preserving `1h` funding cadence, `szDecimals: 2`, `$10` min order notional, and split vs unified collateral semantics (`P6.1`–`P6.5`).
  - Kept order execution (`SUBMIT_ORDER`), EVM Managed (`APPROVE_AGENT_MANAGED`), and Arbitrum bridging (`BRIDGE_TRANSFER`) strictly fail-closed (`HTTP 501 BLOCKED`) and prohibited false cross-chain atomicity (`atomic: false`, compensating spot unwind recovery).
- **Verification Commands After Final Source Edits:**
  - `npm run typecheck`: **exit 0**.
  - `npm test`: **53 passed, 0 failed, 0 skipped** (`P1`–`P6`, including live Hyperliquid Testnet `/info` `P6.5`).
  - `npm run build`: **exit 0** (`next@15.5.12`, 15 API routes + `Trade` / `Managed` / `Hyperliquid Parity` UI modes).
- **Recorded P7 Issues:** Tighten `/api/managed/{account,withdraw}` from authenticated local simulation inputs to unsigned wallet tx preparation + verified receipt confirmation matching Trade `/api/operations/*`; expand Playwright E2E coverage across Managed & Hyperliquid views; resolve Hyperliquid EIP-712 EVM signing / Arbitrum bridge blockers before claiming non-Solana execution; review local `vida_managed` upgrade authority before any deployment.

## 2026-12-07 — P7 Integrated Product Validation, Security Hardening & Release Evidence Index

- **Closed All 7 P7 Audit Issues:**
  1. **On-Chain Managed Flow (`src/managed/vida-managed-runtime.ts`, `app/api/managed/{account,keeper,withdraw,state}/route.ts`, `components/managed-dashboard.tsx`):** Connected `INIT_ACCOUNT`, `OWNER_DEPOSIT_SPL`, `UPDATE_MANDATE`, `SET_PAUSED`, `REVOKE_KEEPER`, `OWNER_RECOVERY_UNWIND`, `PHOENIX_WITHDRAW_TO_CUSTODY`, `OWNER_WITHDRAW_SPL`, and live `runKeeperCycle` directly to `programs/vida_managed` SBF execution on Surfpool.
  2. **Verified Signed Receipts & Cumulative Withdrawal Reservations (`src/managed/vida-managed-service.ts`, `src/persistence/sqlite-store.ts`):** Removed unverified JSON deposit/payout shortcuts; enforced `ManagedPreparedTxBinding` + `verifySignedTransactionAgainstPrepared` + `getParsedTransactionReceipt` + live `readLiveManagedOnChainSnapshot`, and added cumulative reserved balance caps (`EXCEEDS_REMAINING_WITHDRAWAL_ENTITLEMENT`).
  3. **Scoped Idempotency, Executor Wiring & Safe Reconciliation:** Changed SQLite constraint to `UNIQUE(owner_address, idempotency_key)`, wired `executeManagedKeeperCycleOnChain` to execute live SBF CPIs, and replaced nonce-only reconciliation with `ManagedTxVerificationStatus` (`NOT_FOUND_BLOCKHASH_ACTIVE` keeps `UNKNOWN_OUTCOME`).
  4. **Size-Aware Economics & Spot/Perp/Fee Net PnL:** Computed Phoenix taker fees, spread/slippage impact, and SOL network gas dynamically in `readLiveManagedMarketInputs` with `expectedFundingCarryUsdcAtomic: null` (`UNAVAILABLE_IN_LOCAL_FIXTURE`), and extended `computeNetPerformance` across USDC, marked WSOL, `fakeUsdc`, Phoenix collateral, perp PnL, and fees.
  5. **Rust `vida_managed` Authority Hardening (`programs/vida_managed/src/*`):** Upgraded `AccountConfig` (`LEN = 373`) with cumulative keeper exposure limits, direct on-chain `PerpAssetMap` mark price extraction (`read_trusted_perp_mark_ticks`), owner-policy swap `min_out_amount` floor (`compute_owner_policy_swap_min_out`), keeper restriction to basis-carry (`SHORT` open or `ReduceOnly LONG` close), and exact CPI index validation (`A1`–`A15` passing on Surfpool).
  6. **Hyperliquid Precision & Hedge Matching (`src/adapters/hyperliquid.ts`):** Implemented L1 5-significant-figure + `6 - szDecimals` price formatting (`formatHyperliquidPerpPrice`), exact `szDecimals` lot rounding, and cross-chain `hedgedSolLamports` vs `residualUnhedgedSolLamports` computation while keeping EVM EIP-712 execution, `approveAgent`, and bridging fail-closed (`501 BLOCKED`).
  7. **CI Rust Verification, Integrated E2E & Release Governance (`.github/workflows/ci.yml`, `tests/e2e/trade-ui.spec.ts`, `docs/ACCEPTANCE_MAP.md`):** Added `cargo test --locked -p vida_managed` (`1.100.1`) to CI and expanded Playwright E2E across Trade, Managed (real Wallet Standard on-chain signing + mobile `390x844`), and Hyperliquid Parity modes.
- **Operating & Owner Recovery Instructions + Deployment / Upgrade Authority Plan:**
  - *Reproducible Local Verification:* Start WSL2 `surfpool start --network mainnet --ci --no-deploy --host 0.0.0.0 --port 8899`, run `npx tsx scripts/local-surfpool-init.ts`, then run `npm run test:surfpool`, `npm run test:p4`, `npm run test:e2e`, `npm test`, and `cargo test -p vida_managed`.
  - *Unilateral Owner Recovery (Keeper Offline / Compromised / Revoked):* Owner signs `SetPaused(true)` (and optionally `SetKeeper(11111111111111111111111111111111, 0)`), closes any open perp short (`ExecutePhoenixOrder` `ReduceOnly LONG`), exits Custody WSOL -> USDC via Jupiter (`ExecuteJupiterSwap`), waits 150 Phoenix cooldown slots -> `ExecutePhoenixWithdrawToCustody`, and invokes `OwnerWithdrawSpl` back to owner ATAs. Keeper holds zero withdrawal path (`6004` / `6017`).
  - *Pre-Production Deployment Gate (Currently Unauthorized / BLOCKED):* Freeze/multisig-transfer `vida_managed` upgrade authority, obtain real-venue Phoenix onboarding & margin/funding metadata, qualify live third-party wallet signing (`C09`) and Devnet/Mainnet routes, and separately qualify Hyperliquid EIP-712 + Arbitrum bridge prior to any funded execution.
- **Final Verification Results (Post Final Source & E2E Edits):**
  - `cargo test -p vida_managed`: **3 passed, 0 failed**
  - `cargo build-sbf`: **exit 0** (`target/deploy/vida_managed.so`, `139K`)
  - `npm run test:p4`: **1 passed, 0 failed, 0 skipped** (Surfpool SBF + `A1`–`A15`)
  - `npm run test:surfpool`: **8 passed, 0 failed, 0 skipped** (`S2.1`–`S2.8`)
  - `npm run test:e2e`: **1 passed (41.3s)** (integrated Trade + Managed + Hyperliquid Chromium E2E, desktop `1440x900` + mobile `390x844`)
  - `npm run typecheck`: **exit 0**; `npm test`: **53 passed, 0 failed, 0 skipped**; `npm run build`: **exit 0** (`next@15.5.12`)
