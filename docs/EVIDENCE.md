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
