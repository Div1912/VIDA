# VIDA project state

**Updated:** 2026-12-07. **Repository state:** **P1 PASSED** (`14/14` deterministic tests verified on clean temporary clone `361b18f`). **P0 remains BLOCKED** (no single deployed Devnet or unmodified Surfpool environment supports both spot and perp legs end-to-end). **P2 not started.**

## Active work

- **P1 Gate:** **PASSED** (`src/domain/*`, `tests/p1-*.test.ts` — `14/14` passed, `0` skipped, `tsc --noEmit` exit `0`, verified on clean clone).
- **P0 Gate:** **BLOCKED** — awaiting resolution of a single compatible test environment for both strategy legs before starting P2.
- **Owner:** implementation owner.
- **Exact next action:** Resolve one complete test environment for both legs: either (a) obtain Velocity's Devnet `<FAUCET_PROGRAM_ID>` (and run Linux `yellowstone-grpc` in WSL2 + seed a Raydium `SOL/dUSDT` CPMM pool), or (b) run a localnet Phoenix+Ember Surfpool/LiteSVM environment using explicit localnet authorities while keeping local simulation distinct from deployed P0/P2 gates.

## Environment Qualification Summary

1. **Git / Reproducibility (Task 1):** `src/`, `tests/`, `scripts/`, `docs/`, `prompts/`, `AGENTS.md`, `VIDA_PRODUCT.md`, `package.json`, `package-lock.json` tracked; secrets/artifacts excluded via `.gitignore`. Clean clone verified (`npm ci` + `npm run typecheck` + `npm test` -> `14/14` passed).
2. **Raydium Devnet Reconciliation (Task 2):** All 3 txs (`25KSZc...`, `4Q8JZ4...`, `3PjT7V...`) reconciled to the exact lamport: `run1_fwd` (`+145,020` `dUSDC`, `-1,759,475` lamports incl. rent+fee) + `run2_fwd` (`+145,020` `dUSDC`, `-1,005,000` lamports) + `run2_rev` (`-290,040` `dUSDC`, `+1,985,003` lamports). `SOL/dUSDT` has `0` pools on Devnet.
3. **Phoenix WSL2 LiteSVM (Task 3):** Verified `.so` SHA-256 hashes in WSL2 Ubuntu (`bun 1.4.5`, `RISE_SDK_LOCALNET_REQUIRE_PROGRAMS=1`): `sdk-localnet-fixture.test.ts` **8/8 passed**; `sdk-localnet-vm.test.ts` **2/2 core Phoenix+Ember tests passed** (2 Flight tests failed: missing `RISE_SDK_LOCALNET_FLIGHT_SO`); `sdk-localnet-flows.test.ts` **21/22 passed** (1 Hawkeye test failed: missing `RISE_SDK_LOCALNET_HAWKEYE_SO`).
4. **Surfpool 1.9.0 Mainnet-Fork (Task 4):**
   - **Jupiter Swap V2 `/build` (`SOL <-> USDC`):** **PASSED** locally on `http://127.0.0.1:8899` (forward `56fX9j...xUo7C` `+626444` USDC; reverse `4J2CYT...jVSBc` `USDC->0`, `netSolDelta -1506876`).
   - **Phoenix Perps (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`):** **BLOCKED on unmodified mainnet-fork** — `buildRegisterIxs` requires Phoenix backend co-signer `EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z` (`/v1/exchange/send-register-ixs` targets mainnet), and `SOL` spline (`EVhkqu...KEqM`) requires `oracleAuthority` (`8wTcJd...CMidR`, `spotPriceStaleThreshold: 50` slots).
5. **Velocity Devnet (Task 5):** Preserved (`vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P` & `SOL-PERP` active; blocked on undocumented `<FAUCET_PROGRAM_ID>` for `dUSDT` and Windows `yellowstone-grpc` NAPI).
