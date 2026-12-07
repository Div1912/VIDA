import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, AuthError } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      address?: string;
      nonce?: string;
      signatureBase64?: string;
    };
    if (!body.address || !body.nonce || !body.signatureBase64) {
      return NextResponse.json(
        { error: 'address, nonce, and signatureBase64 are required', code: 'INVALID_AUTH_PAYLOAD' },
        { status: 400 },
      );
    }
    const runtime = getVidaTradeRuntime();
    const verified = await runtime.verifyAuthChallenge({
      address: body.address,
      nonce: body.nonce,
      signatureBase64: body.signatureBase64,
    });

    const res = NextResponse.json({
      authenticatedAddress: verified.authenticatedAddress,
      issuedAtMs: verified.issuedAtMs,
      expiresAtMs: verified.expiresAtMs,
      sessionToken: verified.sessionToken,
    });
    res.cookies.set(AUTH_COOKIE_NAME, verified.sessionToken, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      maxAge: Math.floor((verified.expiresAtMs - verified.issuedAtMs) / 1000),
    });
    return res;
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Auth verify failed', code: 'AUTH_VERIFY_FAILED' },
      { status: 400 },
    );
  }
}
