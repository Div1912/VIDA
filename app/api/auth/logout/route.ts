import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const runtime = getVidaTradeRuntime();
  const token = extractSessionTokenFromRequest(req);
  runtime.revokeSession(token);
  const res = NextResponse.json({ loggedOut: true });
  res.cookies.set(AUTH_COOKIE_NAME, '', { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 0 });
  return res;
}
