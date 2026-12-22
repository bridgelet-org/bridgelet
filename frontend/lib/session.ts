export const SESSION_COOKIE = 'bridgelet_session';

export interface Session {
  address: string;
  expiresAt: number;
}

interface SessionPayload {
  sub?: unknown;
  exp?: unknown;
  role?: unknown;
  type?: unknown;
}

export function readSessionToken(token: string | undefined | null): Session | null {
  if (!token) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'),
    ) as SessionPayload;
    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp * 1000 <= Date.now() ||
      payload.role !== 'sender' ||
      payload.type !== 'api'
    ) {
      return null;
    }

    return { address: payload.sub, expiresAt: payload.exp * 1000 };
  } catch {
    return null;
  }
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: maxAgeSeconds <= 0 ? 0 : Math.max(1, Math.floor(maxAgeSeconds)),
  };
}
