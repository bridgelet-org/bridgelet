import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, readSessionToken } from '@/lib/session';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = readSessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  return NextResponse.json(
    {
      authenticated: Boolean(session),
      address: session?.address ?? null,
      expiresAt: session ? new Date(session.expiresAt).toISOString() : null,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
