'use client';

import { getWallets } from '@wallet-standard/app';
import type { IdentifierString, Wallet, WalletAccount } from '@wallet-standard/base';
import {
  SolanaSignMessage,
  SolanaSignTransaction,
  type SolanaSignMessageFeature,
  type SolanaSignTransactionFeature,
} from '@solana/wallet-standard-features';

export interface DiscoveredSolanaWallet {
  readonly name: string;
  readonly icon?: string;
  readonly chains: readonly string[];
  readonly wallet: Wallet;
}

export interface ConnectedBrowserWallet {
  readonly walletName: string;
  readonly address: string;
  readonly account: WalletAccount;
  readonly wallet: Wallet;
  readonly chain: IdentifierString;
}

export class BrowserWalletError extends Error {
  constructor(
    readonly code:
      | 'NO_WALLET_INSTALLED'
      | 'CONNECT_REJECTED'
      | 'SIGN_REJECTED'
      | 'UNSUPPORTED_WALLET'
      | 'UNSUPPORTED_LOCALNET_CHAIN',
    message: string,
  ) {
    super(message);
    this.name = 'BrowserWalletError';
  }
}

export function listSolanaStandardWallets(): DiscoveredSolanaWallet[] {
  if (typeof window === 'undefined') return [];
  const registry = getWallets();
  return registry
    .get()
    .filter((w) => {
      const hasConnect = 'standard:connect' in w.features;
      const hasSignTx = SolanaSignTransaction in w.features;
      const supportsSolana = w.chains.some((c) => c.startsWith('solana:'));
      return hasConnect && hasSignTx && supportsSolana;
    })
    .map((w) => ({
      name: w.name,
      icon: w.icon,
      chains: w.chains,
      wallet: w,
    }));
}

export function subscribeSolanaWallets(onChange: (wallets: DiscoveredSolanaWallet[]) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const registry = getWallets();
  const emit = () => onChange(listSolanaStandardWallets());
  const offReg = registry.on('register', emit);
  const offUnreg = registry.on('unregister', emit);
  emit();
  return () => {
    offReg();
    offUnreg();
  };
}

export async function connectStandardWallet(
  wallet: Wallet,
  options?: { requiredChain?: IdentifierString },
): Promise<ConnectedBrowserWallet> {
  const connectFeature = wallet.features['standard:connect'] as
    | { connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly WalletAccount[] }> }
    | undefined;
  if (!connectFeature) {
    throw new BrowserWalletError('UNSUPPORTED_WALLET', `${wallet.name} does not support standard:connect`);
  }
  if (!(SolanaSignTransaction in wallet.features)) {
    throw new BrowserWalletError(
      'UNSUPPORTED_WALLET',
      `${wallet.name} does not support solana:signTransaction`,
    );
  }

  let accounts: readonly WalletAccount[];
  try {
    const res = await connectFeature.connect();
    accounts = res.accounts;
  } catch (err) {
    throw new BrowserWalletError(
      'CONNECT_REJECTED',
      err instanceof Error ? err.message : 'Wallet connection rejected by user',
    );
  }

  const requiredChain: IdentifierString = options?.requiredChain ?? ('solana:localnet' as IdentifierString);
  const matchingAccount = accounts.find((a) => a.chains.includes(requiredChain));
  if (!matchingAccount) {
    throw new BrowserWalletError(
      'UNSUPPORTED_LOCALNET_CHAIN',
      `${wallet.name} does not advertise required chain ${requiredChain}; refusing silent fallback to ${accounts[0]?.chains.join(', ') ?? 'devnet/mainnet'}`,
    );
  }

  return {
    walletName: wallet.name,
    address: matchingAccount.address,
    account: matchingAccount,
    wallet,
    chain: requiredChain,
  };
}

export async function disconnectStandardWallet(wallet: Wallet): Promise<void> {
  const disc = wallet.features['standard:disconnect'] as
    | { disconnect: () => Promise<void> }
    | undefined;
  if (disc) {
    await disc.disconnect();
  }
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

/**
 * Request an actual owner signature over prepared unsigned Solana transaction wire bytes
 * via Wallet Standard (`solana:signTransaction`). Never approves or signs with a fixture key.
 */
export async function signUnsignedTxWithBrowserWallet(params: {
  connected: ConnectedBrowserWallet;
  unsignedTxBase64: string;
}): Promise<{ signedTxBase64: string }> {
  const feature = params.connected.wallet.features[SolanaSignTransaction] as
    | SolanaSignTransactionFeature[typeof SolanaSignTransaction]
    | undefined;
  if (!feature) {
    throw new BrowserWalletError(
      'UNSUPPORTED_WALLET',
      `${params.connected.walletName} lacks solana:signTransaction`,
    );
  }

  const unsignedBytes = base64ToUint8Array(params.unsignedTxBase64);
  try {
    const outputs = await feature.signTransaction({
      account: params.connected.account,
      transaction: unsignedBytes,
      chain: params.connected.chain,
    });
    if (!outputs || outputs.length === 0 || !outputs[0].signedTransaction) {
      throw new BrowserWalletError('SIGN_REJECTED', 'Wallet returned empty signed transaction');
    }
    return {
      signedTxBase64: uint8ArrayToBase64(outputs[0].signedTransaction),
    };
  } catch (err) {
    if (err instanceof BrowserWalletError) throw err;
    throw new BrowserWalletError(
      'SIGN_REJECTED',
      err instanceof Error ? err.message : 'User rejected transaction signature in browser wallet',
    );
  }
}

/**
 * Request an Ed25519 off-chain signature over an ownership challenge via `solana:signMessage`.
 */
export async function signMessageWithBrowserWallet(params: {
  connected: ConnectedBrowserWallet;
  message: string;
}): Promise<{ signatureBase64: string }> {
  const feature = params.connected.wallet.features[SolanaSignMessage] as
    | SolanaSignMessageFeature[typeof SolanaSignMessage]
    | undefined;
  if (!feature) {
    throw new BrowserWalletError(
      'UNSUPPORTED_WALLET',
      `${params.connected.walletName} lacks solana:signMessage for ownership challenge`,
    );
  }
  const msgBytes = new TextEncoder().encode(params.message);
  try {
    const outputs = await feature.signMessage({
      account: params.connected.account,
      message: msgBytes,
    });
    if (!outputs || outputs.length === 0 || !outputs[0].signature) {
      throw new BrowserWalletError('SIGN_REJECTED', 'Wallet returned empty message signature');
    }
    return {
      signatureBase64: uint8ArrayToBase64(outputs[0].signature),
    };
  } catch (err) {
    if (err instanceof BrowserWalletError) throw err;
    throw new BrowserWalletError(
      'SIGN_REJECTED',
      err instanceof Error ? err.message : 'User rejected ownership challenge signature',
    );
  }
}
