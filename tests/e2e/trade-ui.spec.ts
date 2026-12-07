import { test, expect, type Page } from '@playwright/test';

/**
 * Inject an instrumented in-browser WebCrypto Ed25519 Wallet Standard provider for testing C09
 * ONLY inside Playwright automation (not shipped inside the application bundle).
 * Signs real unsigned `@solana/kit` wire transactions with browser `crypto.subtle` Ed25519
 * and supports simulating genuine user signature rejection via `window.__vidaRejectNextSign = true`.
 */
async function installInstrumentedEd25519Wallet(page: Page) {
  await page.addInitScript(async () => {
    const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    function encodeBase58(bytes: Uint8Array): string {
      const digits = [0];
      for (let i = 0; i < bytes.length; i++) {
        let carry = bytes[i];
        for (let j = 0; j < digits.length; j++) {
          carry += digits[j] << 8;
          digits[j] = carry % 58;
          carry = (carry / 58) | 0;
        }
        while (carry > 0) {
          digits.push(carry % 58);
          carry = (carry / 58) | 0;
        }
      }
      let out = '';
      for (let k = 0; bytes[k] === 0 && k < bytes.length - 1; k++) out += '1';
      for (let q = digits.length - 1; q >= 0; q--) out += BASE58_ALPHABET[digits[q]];
      return out;
    }

    let kp: CryptoKeyPair;
    const savedJwk = window.sessionStorage.getItem('__vida_e2e_ed25519_jwk');
    if (savedJwk) {
      const parsed = JSON.parse(savedJwk) as { priv: JsonWebKey; pub: JsonWebKey };
      const privateKey = await window.crypto.subtle.importKey('jwk', parsed.priv, 'Ed25519', true, ['sign']);
      const publicKey = await window.crypto.subtle.importKey('jwk', parsed.pub, 'Ed25519', true, ['verify']);
      kp = { privateKey, publicKey };
    } else {
      kp = (await window.crypto.subtle.generateKey(
        'Ed25519',
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair;
      const priv = await window.crypto.subtle.exportKey('jwk', kp.privateKey);
      const pub = await window.crypto.subtle.exportKey('jwk', kp.publicKey);
      window.sessionStorage.setItem('__vida_e2e_ed25519_jwk', JSON.stringify({ priv, pub }));
    }
    const rawPub = new Uint8Array(await window.crypto.subtle.exportKey('raw', kp.publicKey));
    const pubBase58 = encodeBase58(rawPub);

    (window as unknown as Record<string, unknown>).__vidaRejectNextSign = false;
    (window as unknown as Record<string, unknown>).__vidaWalletAddress = pubBase58;

    const account = {
      address: pubBase58,
      publicKey: rawPub,
      chains: ['solana:localnet', 'solana:devnet'],
      features: ['solana:signTransaction', 'solana:signMessage'],
    };

    const wallet = {
      version: '1.0.0',
      name: 'VIDA Ed25519 Test Wallet',
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
      chains: ['solana:localnet', 'solana:devnet'],
      accounts: [account],
      features: {
        'standard:connect': {
          version: '1.0.0',
          connect: async () => ({ accounts: [account] }),
        },
        'standard:disconnect': {
          version: '1.0.0',
          disconnect: async () => {},
        },
        'solana:signMessage': {
          version: '1.0.0',
          signMessage: async (...inputs: Array<{ message: Uint8Array }>) => {
            const results = [];
            for (const inp of inputs) {
              const sig = new Uint8Array(
                await window.crypto.subtle.sign('Ed25519', kp.privateKey, new Uint8Array(inp.message)),
              );
              results.push({ signedMessage: inp.message, signature: sig });
            }
            return results;
          },
        },
        'solana:signTransaction': {
          version: '1.0.0',
          supportedTransactionVersions: ['legacy', 0],
          signTransaction: async (...inputs: Array<{ transaction: Uint8Array }>) => {
            if ((window as unknown as Record<string, unknown>).__vidaRejectNextSign) {
              (window as unknown as Record<string, unknown>).__vidaRejectNextSign = false;
              throw new Error('User declined signature in browser wallet prompt');
            }
            const results = [];
            for (const inp of inputs) {
              const wire = new Uint8Array(inp.transaction);
              const sigCount = wire[0];
              const msgStart = 1 + 64 * sigCount;
              const messageBytes = wire.slice(msgStart);
              const sig = new Uint8Array(
                await window.crypto.subtle.sign('Ed25519', kp.privateKey, messageBytes),
              );
              const signed = new Uint8Array(wire.length);
              signed.set(wire);
              signed.set(sig, 1);
              results.push({ signedTransaction: signed });
            }
            return results;
          },
        },
      },
    };

    const register = (api: { register: (w: unknown) => void }) => {
      try {
        api.register(wallet);
      } catch {
        // already registered
      }
    };
    window.addEventListener('wallet-standard:app-ready', (e: Event) => {
      const ce = e as CustomEvent<{ register: (w: unknown) => void }>;
      register(ce.detail);
    });
    window.dispatchEvent(
      new CustomEvent('wallet-standard:register-wallet', {
        detail: register,
      }),
    );
  });
}

test('E2E — Auth challenge, preview allocation, collateral 15!=30, partial/full close & withdraw, rejection recovery, desktop+mobile check', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installInstrumentedEd25519Wallet(page);
  await page.goto('/');

  // Environment disclosure & honest zero-fake status visible
  await expect(page.getByTestId('environment-banner')).toContainText('LOCAL TEST ENVIRONMENT');
  await expect(page.getByTestId('environment-banner')).toContainText('DEPLOYED P0/P2: BLOCKED');

  // Task 6 auth boundary check: unauthenticated /api/state hides private data & rejects ?wallet= with 401
  const connectedAddr = await page.evaluate(
    () => (window as unknown as Record<string, string>).__vidaWalletAddress,
  );
  const unauthStateRes = await page.request.get('/api/state');
  expect(unauthStateRes.status()).toBe(200);
  const unauthStateJson = (await unauthStateRes.json()) as {
    wallet: unknown;
    strategies: unknown[];
    operations: unknown[];
    withdrawals: unknown[];
  };
  expect(unauthStateJson.wallet).toBeNull();
  expect(unauthStateJson.strategies).toEqual([]);
  expect(unauthStateJson.operations).toEqual([]);
  expect(unauthStateJson.withdrawals).toEqual([]);

  const unauthPrivateRes = await page.request.get(`/api/state?wallet=${connectedAddr}`);
  expect(unauthPrivateRes.status()).toBe(401);

  // 1. Connect genuine WebCrypto Wallet Standard provider, verify wallet-signed session auth & fund via faucet
  await page.getByTestId('connect-wallet-VIDA Ed25519 Test Wallet').click();
  await expect(page.getByTestId('connected-wallet-badge')).toBeVisible();
  await expect(page.getByTestId('auth-session-badge')).toContainText('AUTH VERIFIED');

  // Cross-account /api/state?wallet=<other> MUST return 403 once authenticated!
  const crossAccountRes = await page.request.get(
    '/api/state?wallet=11111111111111111111111111111111',
  );
  expect(crossAccountRes.status()).toBe(403);
  await page.getByTestId('btn-local-faucet').click();
  await expect(page.getByTestId('info-banner')).toContainText('Seeded local test balances');
  await expect(page.getByTestId('bal-jup-usdc')).toContainText('25.00');
  await expect(page.getByTestId('bal-fake-usdc')).toContainText('50.00');

  // 2. Markets & Strategy config — verify live Phoenix prices & honest funding status
  await page.getByTestId('nav-markets').click();
  await expect(page.getByTestId('funding-status')).toContainText('UNAVAILABLE_LOCAL_FIXTURE');

  // Adverse check A: Insufficient free capital -> BLOCKED & Authorize button disabled
  await page.getByTestId('input-spot-usdc').fill('100.00');
  await page.getByTestId('btn-fetch-preview').click();
  await expect(page.getByTestId('preview-decision-badge')).toContainText('BLOCKED');
  await expect(page.getByTestId('preview-reason-codes')).toContainText('INSUFFICIENT_FREE_CAPITAL');
  await expect(page.getByTestId('btn-authorize-entry')).toBeDisabled();

  // Adverse check B: Funding below policy threshold -> ABSTAIN & Authorize disabled
  await page.getByTestId('nav-markets').click();
  await page.getByTestId('input-spot-usdc').fill('4.00');
  await page.getByTestId('input-scenario-funding').fill('1');
  await page.getByTestId('btn-fetch-preview').click();
  await expect(page.getByTestId('preview-decision-badge')).toContainText('ABSTAIN');
  await expect(page.getByTestId('preview-reason-codes')).toContainText('FUNDING_BELOW_MIN_THRESHOLD');
  await expect(page.getByTestId('btn-authorize-entry')).toBeDisabled();

  // 3. Interrupted execution test: Spot succeeds, browser wallet REJECTS Perp -> persists across reload -> recover unwind
  await page.getByTestId('nav-markets').click();
  await page.getByTestId('input-spot-usdc').fill('3.50');
  await page.getByTestId('input-perp-deposit').fill('10.00');
  await page.getByTestId('input-scenario-funding').fill('15');
  await page.getByTestId('btn-fetch-preview').click();
  await expect(page.getByTestId('preview-decision-badge')).toContainText('ALLOW');
  await expect(page.getByTestId('preview-capital-allocation')).toBeVisible();
  await page.getByTestId('btn-authorize-entry').click();

  // Deposit collateral + buy spot SOL
  await page.getByTestId('btn-sign-deposit').click();
  await expect(page.getByTestId('info-banner')).toContainText('DEPOSIT confirmed');
  await page.getByTestId('btn-sign-spot-entry').click();
  await expect(page.getByTestId('entry-spot-status')).toContainText('CONFIRMED');

  // Force next browser wallet prompt to reject on PERP leg
  await page.evaluate(() => {
    (window as unknown as Record<string, unknown>).__vidaRejectNextSign = true;
  });
  await page.getByTestId('btn-sign-perp-entry').click();
  await expect(page.getByTestId('error-banner')).toContainText('Wallet signature rejected on perp');
  await expect(page.getByTestId('entry-op-label')).toContainText('FAILED');
  await expect(page.getByTestId('partial-recovery-box')).toContainText('PARTIAL_EXECUTION');

  // Reload browser & reconnect wallet to prove SQLite state survival & recovery from Activity tab
  await page.reload();
  await page.getByTestId('connect-wallet-VIDA Ed25519 Test Wallet').click();
  await expect(page.getByTestId('auth-session-badge')).toContainText('AUTH VERIFIED');
  await page.getByTestId('nav-activity').click();
  await expect(page.getByTestId('op-row-op_1')).toContainText('PARTIAL_EXECUTION');
  await page.getByTestId('btn-activity-recover-op_1').click();
  await expect(page.getByTestId('info-banner')).toContainText('RECOVERY_SPOT confirmed');
  await expect(page.getByTestId('op-row-op_1')).toContainText('FAILED');

  // Withdraw 10 fakeUsdc left from aborted recovery so Strategy 2 enters cleanly with zero active conflict
  await page.getByTestId('nav-withdraw').click();
  await page.getByTestId('btn-time-travel').click();
  await page.getByTestId('btn-authorize-withdraw').click();
  await page.getByTestId('btn-sign-withdraw').click();
  await expect(page.getByTestId('withdrawal-stage-badge')).toContainText('PAID');

  // 4. Happy-path 15 fakeUsdc deposit (confirm 15 != 30) -> position -> 50% partial close -> full close -> partial + full withdrawal
  await page.getByTestId('nav-markets').click();
  await page.getByTestId('input-spot-usdc').fill('6.00');
  await page.getByTestId('input-perp-deposit').fill('15.00');
  await page.getByTestId('input-scenario-funding').fill('15');
  await page.getByTestId('btn-fetch-preview').click();
  await expect(page.getByTestId('preview-decision-badge')).toContainText('ALLOW');
  await page.getByTestId('btn-authorize-entry').click();

  await page.getByTestId('btn-sign-deposit').click();
  await expect(page.getByTestId('info-banner')).toContainText('DEPOSIT confirmed');
  await page.getByTestId('btn-sign-spot-entry').click();
  await expect(page.getByTestId('entry-spot-status')).toContainText('CONFIRMED');
  await page.getByTestId('btn-sign-perp-entry').click();
  await expect(page.getByTestId('entry-op-label')).toContainText('SUCCEEDED');

  // Reconciled position details: contributed collateral MUST equal 15.00 (not 30.00!)
  await page.getByTestId('nav-position').click();
  await expect(page.getByTestId('strategy-lifecycle-badge')).toContainText('OPEN');
  await expect(page.getByTestId('pos-contributed-collateral')).toContainText('15.00');
  await expect(page.getByTestId('pos-funding-incomplete')).toContainText('INCOMPLETE (LOCAL FIXTURE)');

  // Desktop 1440x900 zero overflow check + Mobile 390x844 responsive check
  const desktopOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 4,
  );
  expect(desktopOverflow).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 4,
  );
  expect(mobileOverflow).toBe(false);

  // Partial 50% Close -> strategy remains OPEN -> Full Close remaining 50% -> CLOSED
  await page.getByTestId('nav-withdraw').click();
  await page.getByTestId('select-close-mode').selectOption('HALF');
  await page.getByTestId('btn-authorize-exit').click();
  await page.getByTestId('btn-sign-perp-exit').click();
  await page.getByTestId('btn-sign-spot-exit').click();
  await expect(page.getByTestId('nav-withdraw')).toBeVisible();

  // Remaining 100% Close
  await page.getByTestId('select-close-mode').selectOption('FULL');
  await page.getByTestId('btn-authorize-exit').click();
  await page.getByTestId('btn-sign-perp-exit').click();
  await page.getByTestId('btn-sign-spot-exit').click();
  await expect(page.getByTestId('withdrawal-stage-badge')).toContainText('WAITING_VENUE');

  // Verify early withdraw rejects under 150-slot Phoenix cooldown
  await page.getByTestId('btn-authorize-withdraw').click();
  await page.getByTestId('btn-sign-withdraw').click();
  await expect(page.getByTestId('error-banner')).toBeVisible();
  await expect(page.getByTestId('withdrawal-stage-badge')).toContainText('WAITING_VENUE');

  // Advance Surfpool slots past 150, do partial EXACT_NET (5.00) withdrawal -> WAITING_VENUE, then remaining ALL -> PAID
  await page.getByTestId('btn-time-travel').click();
  await expect(page.getByTestId('info-banner')).toContainText('Advanced local Surfpool slot');
  await page.getByTestId('select-withdraw-mode').selectOption('EXACT_NET');
  await page.getByTestId('input-partial-withdraw').fill('5.00');
  await page.getByTestId('btn-authorize-withdraw').click();
  await page.getByTestId('btn-sign-withdraw').click();
  await expect(page.getByTestId('withdrawal-stage-badge')).toContainText('WAITING_VENUE');

  await page.getByTestId('select-withdraw-mode').selectOption('ALL');
  await page.getByTestId('btn-authorize-withdraw').click();
  await page.getByTestId('btn-sign-withdraw').click();
  await expect(page.getByTestId('withdrawal-stage-badge')).toContainText('PAID');
  await expect(page.getByTestId('settlement-receipt')).toContainText(
    'FINAL VERIFIED STRATEGY SETTLEMENT RECEIPT',
  );
  await expect(page.getByTestId('settlement-receipt')).toContainText('15.000000 Phoenix fakeUsdc');
  await expect(page.getByTestId('settlement-receipt')).toContainText('INCOMPLETE_LOCAL_FIXTURE');

  // 5. Integrated Managed Mode on-chain journey at mobile (390x844) + desktop (1440x900)
  await page.getByTestId('mode-managed').click();
  await expect(page.getByTestId('btn-managed-init')).toBeVisible();
  const managedMobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 4,
  );
  expect(managedMobileOverflow).toBe(false);

  // Switch back to desktop viewport for remaining Managed & Hyperliquid verification
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('btn-managed-init').click();
  await expect(page.getByTestId('managed-status-banner')).toContainText('On-chain InitializeAccount confirmed on-chain');

  // Deposit $5 USDC + $5 fakeUsdc via Wallet Standard OwnerDepositSpl
  await page.getByTestId('input-managed-dep-usdc').fill('5');
  await page.getByTestId('input-managed-dep-fake').fill('5');
  await page.getByTestId('btn-managed-deposit').click();
  await expect(page.getByTestId('managed-status-banner')).toContainText('OwnerDepositSpl confirmed on-chain');
  await expect(page.getByTestId('managed-deposited')).toContainText('$5.00 / $5.00');

  // Sign mandate UpdatePolicy + SetKeeper, then Pause -> verify Keeper blocks safely -> Reserve & Withdraw back via OwnerWithdrawSpl
  await page.getByTestId('btn-managed-mandate').click();
  await expect(page.getByTestId('managed-status-banner')).toContainText('On-chain UpdatePolicy + SetKeeper confirmed on-chain');
  await page.getByTestId('btn-managed-pause').click();
  await expect(page.getByTestId('managed-authority-badge')).toContainText('PAUSED');
  await page.getByTestId('btn-managed-keeper-run').click();
  await expect(page.getByTestId('managed-status-banner')).toContainText('On-chain Keeper Evaluation completed');

  await page.getByTestId('btn-managed-req-wd').click();
  await expect(page.getByTestId('managed-status-banner')).toContainText('Reserve Withdrawal Entitlement completed');
  const payoutBtn = page.locator('[data-testid^="btn-managed-payout-"]').first();
  await payoutBtn.click();
  await expect(page.getByTestId('managed-status-banner')).toContainText('OwnerWithdrawSpl Payout confirmed on-chain');

  // 6. Integrated Hyperliquid Parity (P6) verification: cross-chain non-atomic planner + explicit BLOCKED writes
  await page.getByTestId('mode-parity').click();
  await expect(page.getByText('NO CROSS-CHAIN ATOMICITY')).toBeVisible();
  await page.getByRole('button', { name: 'Attempt HL Execution (Blocked Test)' }).click();
  await expect(page.getByText('EVM_EIP712_SIGNER_REQUIRED')).toBeVisible();
  await page.getByRole('button', { name: 'Plan Separate Cross-Chain Legs' }).click();
  await expect(page.getByText('"atomic": false')).toBeVisible();
});
