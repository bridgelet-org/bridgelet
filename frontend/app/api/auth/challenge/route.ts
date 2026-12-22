import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOrigin } from '@/lib/same-origin';
import { AuthUpstreamConfigError, callSdkAuth } from '../_proxy';

export const dynamic = 'force-dynamic';

const STELLAR_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;

function requestId(req: NextRequest): string {
  return req.headers.get('x-request-id') ?? crypto.randomUUID();
}

export async function POST(req: NextRequest) {
  const rejected = rejectCrossOrigin(req);
  if (rejected) return rejected;

  const body = (await req.json().catch(() => null)) as { address?: unknown } | null;
  const address = body?.address;
  if (typeof address !== 'string' || !STELLAR_ADDRESS_PATTERN.test(address)) {
    return NextResponse.json({ error: 'A valid Stellar address is required' }, { status: 400 });
  }

  try {
    const upstream = await callSdkAuth('/auth/challenge', { address }, requestId(req));
    return new NextResponse(upstream.text, {
      status: upstream.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof AuthUpstreamConfigError) {
      return NextResponse.json({ error: 'Sign-in is not configured' }, { status: 503 });
    }
    const timedOut = err instanceof Error && err.name === 'AbortError';
    return NextResponse.json(
      { error: timedOut ? 'Sign-in challenge timed out' : 'Sign-in challenge failed' },
      { status: timedOut ? 504 : 502 },
    );
  }
}
