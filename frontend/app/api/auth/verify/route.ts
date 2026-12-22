import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOrigin } from '@/lib/same-origin';
import { SESSION_COOKIE, readSessionToken, sessionCookieOptions } from '@/lib/session';
import { AuthUpstreamConfigError, callSdkAuth } from '../_proxy';

export const dynamic = 'force-dynamic';

const STELLAR_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;

function requestId(req: NextRequest): string {
  return req.headers.get('x-request-id') ?? crypto.randomUUID();
}

export async function POST(req: NextRequest) {
  const rejected = rejectCrossOrigin(req);
  if (rejected) return rejected;

  const body = (await req.json().catch(() => null)) as {
    address?: unknown;
    signedChallenge?: unknown;
  } | null;
  const address = body?.address;
  const signedChallenge = body?.signedChallenge;
  if (
    typeof address !== 'string' ||
    !STELLAR_ADDRESS_PATTERN.test(address) ||
    typeof signedChallenge !== 'string' ||
    !signedChallenge
  ) {
    return NextResponse.json(
      { error: 'A Stellar address and signed challenge are required' },
      { status: 400 },
    );
  }

  try {
    const upstream = await callSdkAuth(
      '/auth/verify',
      { address, signedChallenge },
      requestId(req),
    );
    if (upstream.status < 200 || upstream.status >= 300) {
      return new NextResponse(upstream.text, {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    const data = JSON.parse(upstream.text) as { token?: unknown };
    const token = typeof data.token === 'string' ? data.token : '';
    const session = readSessionToken(token);
    if (!session || session.address !== address) {
      return NextResponse.json({ error: 'Sign-in returned an invalid session' }, { status: 502 });
    }

    const response = NextResponse.json({
      address: session.address,
      expiresAt: new Date(session.expiresAt).toISOString(),
    });
    response.cookies.set(
      SESSION_COOKIE,
      token,
      sessionCookieOptions((session.expiresAt - Date.now()) / 1000),
    );
    return response;
  } catch (err) {
    if (err instanceof AuthUpstreamConfigError) {
      return NextResponse.json({ error: 'Sign-in is not configured' }, { status: 503 });
    }
    const timedOut = err instanceof Error && err.name === 'AbortError';
    return NextResponse.json(
      { error: timedOut ? 'Sign-in verification timed out' : 'Sign-in verification failed' },
      { status: timedOut ? 504 : 502 },
    );
  }
}
