import { NextRequest, NextResponse } from 'next/server';

/**
 * Rejects browser requests whose Origin does not match the Host serving this
 * app. Requests without an Origin header (server-to-server, curl) are allowed;
 * the session cookie is the authorization boundary for those callers.
 */
export function rejectCrossOrigin(req: NextRequest): NextResponse | null {
  const origin = req.headers.get('origin');
  if (!origin) return null;

  const forwardedHost = req.headers.get('x-forwarded-host');
  const host = (forwardedHost ?? req.headers.get('host'))?.split(',')[0]?.trim();
  if (!host) {
    return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
  }

  try {
    if (new URL(origin).host !== host) {
      return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
  }

  return null;
}
