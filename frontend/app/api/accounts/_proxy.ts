import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, readSessionToken, type Session } from '@/lib/session';

const SDK_URL = process.env.BRIDGELET_SDK_URL;

// POST /accounts creates the Horizon account, initialises the Soroban contract and
// polls for confirmation: routinely >10s on testnet (and Render cold starts add more).
const UPSTREAM_TIMEOUT_MS = 55_000;

const FORWARDABLE_RESPONSE_HEADERS = ['content-type', 'retry-after'];

const CREATE_LIMIT = 10;
const CREATE_WINDOW_MS = 60_000;
const createAttemptsByIp = new Map<string, number[]>();
const createAttemptsBySession = new Map<string, number[]>();

class ConfigError extends Error {}

function assertConfigured(): { sdkUrl: string } {
  if (!SDK_URL) {
    console.error('[bridgelet/accounts] Missing required env var: BRIDGELET_SDK_URL');
    throw new ConfigError();
  }
  return { sdkUrl: SDK_URL };
}

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded ?? req.headers.get('x-real-ip') ?? 'local';
}

function recentAttempts(map: Map<string, number[]>, key: string, now: number): number[] {
  const attempts = (map.get(key) ?? []).filter((timestamp) => now - timestamp < CREATE_WINDOW_MS);
  if (attempts.length === 0) {
    map.delete(key);
  } else {
    map.set(key, attempts);
  }
  return attempts;
}

function retryAfter(attempts: number[], now: number): { allowed: false; retryAfter: number } {
  const oldest = attempts[0] ?? now;
  return {
    allowed: false,
    retryAfter: Math.max(1, Math.ceil((oldest + CREATE_WINDOW_MS - now) / 1000)),
  };
}

function checkCreateRateLimit(
  req: NextRequest,
  address: string,
): { allowed: true } | { allowed: false; retryAfter: number } {
  const now = Date.now();
  const ip = clientIp(req);
  const ipAttempts = recentAttempts(createAttemptsByIp, ip, now);
  const sessionAttempts = recentAttempts(createAttemptsBySession, address, now);

  if (ipAttempts.length >= CREATE_LIMIT) {
    return retryAfter(ipAttempts, now);
  }
  if (sessionAttempts.length >= CREATE_LIMIT) {
    return retryAfter(sessionAttempts, now);
  }

  ipAttempts.push(now);
  sessionAttempts.push(now);
  createAttemptsByIp.set(ip, ipAttempts);
  createAttemptsBySession.set(address, sessionAttempts);
  return { allowed: true };
}

function getSession(req: NextRequest): { session: Session; token: string } | null {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = readSessionToken(token);
  if (!session || !token) return null;
  return { session, token };
}

function buildResponseHeaders(upstream: Response): Headers {
  const headers = new Headers();
  for (const key of FORWARDABLE_RESPONSE_HEADERS) {
    const value = upstream.headers.get(key);
    if (value) headers.set(key, value);
  }
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  headers.set('Cache-Control', 'no-store');
  return headers;
}

export function getRequestId(req: NextRequest): string {
  return req.headers.get('x-request-id') ?? crypto.randomUUID();
}

export async function forwardAccountsRequest(
  req: NextRequest,
  path: string,
  init: RequestInit,
  requestId: string,
): Promise<NextResponse> {
  const auth = getSession(req);
  if (!auth) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  if (init.method === 'POST' && path === '/accounts') {
    const rate = checkCreateRateLimit(req, auth.session.address);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many account creation requests. Please wait before retrying.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfter) } },
      );
    }
  }

  let sdkUrl: string;
  try {
    ({ sdkUrl } = assertConfigured());
  } catch {
    return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await fetch(`${sdkUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${auth.token}`,
        'X-Request-Id': requestId,
      },
      signal: controller.signal,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    console.error(
      `[bridgelet/accounts] upstream fetch failed (requestId=${requestId})`,
      isAbort ? 'timed out' : err,
    );
    return NextResponse.json(
      { error: isAbort ? 'Upstream request timed out' : 'Upstream request failed' },
      { status: isAbort ? 504 : 502 },
    );
  } finally {
    clearTimeout(timeout);
  }

  const data = await upstream.text();
  return new NextResponse(data, {
    status: upstream.status,
    headers: buildResponseHeaders(upstream),
  });
}

export function parseJsonBodyOrError(raw: string): NextResponse | null {
  if (raw.length === 0) return null;
  try {
    JSON.parse(raw);
    return null;
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 });
  }
}
