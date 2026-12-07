import { createHash, randomBytes } from 'node:crypto';
import {
  address,
  getPublicKeyFromAddress,
  verifySignature,
  type SignatureBytes,
} from '@solana/kit';
import type { NextRequest } from 'next/server';
import type { VidaSqliteStore } from '../persistence/sqlite-store.js';

export const AUTH_COOKIE_NAME = 'vida_session';
export const AUTH_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const AUTH_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export class AuthError extends Error {
  constructor(
    readonly httpStatus: 401 | 403,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function buildCanonicalAuthChallengeMessage(params: {
  address: string;
  nonce: string;
  issuedAtMs: number;
  expiresAtMs: number;
  environment: string;
}): string {
  return [
    'VIDA Local Trade Authentication',
    `Address: ${params.address}`,
    `Environment: ${params.environment}`,
    `Nonce: ${params.nonce}`,
    `IssuedAt: ${new Date(params.issuedAtMs).toISOString()}`,
    `ExpiresAt: ${new Date(params.expiresAtMs).toISOString()}`,
    'Purpose: Authenticate individual wallet ownership for VIDA Trade operations. Does not authorize asset transfers.',
  ].join('\n');
}

export function issueWalletAuthChallenge(
  store: VidaSqliteStore,
  params: { address: string; nowMs?: number; ttlMs?: number; environment?: string },
): {
  readonly address: string;
  readonly nonce: string;
  readonly message: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
} {
  // Validate canonical Solana address format
  const canonicalAddress = address(params.address);
  const nowMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? AUTH_CHALLENGE_TTL_MS;
  const expiresAtMs = nowMs + ttlMs;
  const nonce = randomBytes(16).toString('hex');
  const message = buildCanonicalAuthChallengeMessage({
    address: canonicalAddress,
    nonce,
    issuedAtMs: nowMs,
    expiresAtMs,
    environment: params.environment ?? 'LOCAL_SURFPOOL',
  });

  store.saveAuthChallenge({
    nonce,
    address: canonicalAddress,
    message,
    issuedAtMs: nowMs,
    expiresAtMs,
    consumedAtMs: null,
  });

  return {
    address: canonicalAddress,
    nonce,
    message,
    issuedAtMs: nowMs,
    expiresAtMs,
  };
}

export async function verifyWalletAuthChallengeAndCreateSession(
  store: VidaSqliteStore,
  params: {
    address: string;
    nonce: string;
    signatureBase64: string;
    nowMs?: number;
    sessionTtlMs?: number;
  },
): Promise<{
  readonly authenticatedAddress: string;
  readonly sessionToken: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}> {
  const nowMs = params.nowMs ?? Date.now();
  const canonicalAddress = address(params.address);
  const challenge = store.loadAuthChallenge(params.nonce);

  if (!challenge) {
    throw new AuthError(401, 'CHALLENGE_NOT_FOUND', 'Authentication challenge not found');
  }
  if (challenge.address !== canonicalAddress) {
    throw new AuthError(
      403,
      'CHALLENGE_ADDRESS_MISMATCH',
      `Challenge was issued for ${challenge.address}, not ${canonicalAddress}`,
    );
  }
  if (challenge.consumedAtMs !== null) {
    throw new AuthError(
      401,
      'CHALLENGE_REPLAYED',
      'Authentication challenge nonce has already been used',
    );
  }
  if (nowMs >= challenge.expiresAtMs) {
    throw new AuthError(
      401,
      'CHALLENGE_EXPIRED',
      'Authentication challenge has expired; request a new challenge',
    );
  }

  const sigBytes = new Uint8Array(Buffer.from(params.signatureBase64, 'base64'));
  if (sigBytes.length !== 64) {
    throw new AuthError(
      401,
      'INVALID_CHALLENGE_SIGNATURE_LENGTH',
      `Expected 64-byte Ed25519 signature, received ${sigBytes.length} bytes`,
    );
  }

  const pubKey = await getPublicKeyFromAddress(canonicalAddress);
  const msgBytes = new Uint8Array(Buffer.from(challenge.message, 'utf8'));
  const valid = await verifySignature(pubKey, sigBytes as SignatureBytes, msgBytes);
  if (!valid) {
    throw new AuthError(
      401,
      'INVALID_CHALLENGE_SIGNATURE',
      `Ed25519 signature failed verification for ${canonicalAddress}`,
    );
  }

  const sessionToken = randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(sessionToken);
  const expiresAtMs = nowMs + (params.sessionTtlMs ?? AUTH_SESSION_TTL_MS);

  store.runInTransaction(() => {
    const consumed = store.consumeAuthChallengeOnce(params.nonce, nowMs);
    if (!consumed) {
      throw new AuthError(
        401,
        'CHALLENGE_REPLAYED',
        'Authentication challenge nonce was concurrently consumed',
      );
    }
    store.saveAuthSession({
      tokenHash,
      address: canonicalAddress,
      issuedAtMs: nowMs,
      expiresAtMs,
      revokedAtMs: null,
    });
  });

  return {
    authenticatedAddress: canonicalAddress,
    sessionToken,
    issuedAtMs: nowMs,
    expiresAtMs,
  };
}

export function resolveAuthenticatedSession(
  store: VidaSqliteStore,
  sessionToken: string | undefined | null,
  nowMs = Date.now(),
): { readonly address: string; readonly expiresAtMs: number } | null {
  if (!sessionToken) return null;
  const tokenHash = hashSessionToken(sessionToken);
  const session = store.loadAuthSession(tokenHash);
  if (!session) return null;
  if (session.revokedAtMs !== null) return null;
  if (nowMs >= session.expiresAtMs) return null;
  return {
    address: session.address,
    expiresAtMs: session.expiresAtMs,
  };
}

export function extractSessionTokenFromRequest(req: NextRequest): string | undefined {
  const cookieVal = req.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (cookieVal) return cookieVal;
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return undefined;
}

export function requireRequestAuthenticatedActor(
  req: NextRequest,
  store: VidaSqliteStore,
  claimedUserAddress?: string,
): string {
  const token = extractSessionTokenFromRequest(req);
  const session = resolveAuthenticatedSession(store, token);
  if (!session) {
    throw new AuthError(
      401,
      'UNAUTHENTICATED_SESSION',
      'Authenticated wallet session required. Sign an ownership challenge first.',
    );
  }
  if (claimedUserAddress && claimedUserAddress !== session.address) {
    throw new AuthError(
      403,
      'ACTOR_ADDRESS_MISMATCH',
      `Authenticated wallet ${session.address} cannot act on behalf of ${claimedUserAddress}`,
    );
  }
  return session.address;
}
