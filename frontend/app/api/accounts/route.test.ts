// @vitest-environment node

import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const SDK_URL = 'http://sdk.test';
const SHARED_SDK_TOKEN = 'shared-admin-token-must-not-be-forwarded';
const WALLET = 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI';

const fetchMock = vi.fn();

let accountsRoute: typeof import('./route');
let accountRoute: typeof import('./[id]/route');
let eventsRoute: typeof import('./[id]/events/route');
let claimLinkRoute: typeof import('./[id]/claim-link/route');
let prepareRoute: typeof import('./prepare/route');

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function makeSenderToken(address = WALLET, lifetimeSeconds = 3600): string {
  const now = Math.floor(Date.now() / 1000);
  return [
    base64url({ alg: 'HS256', typ: 'JWT' }),
    base64url({
      sub: address,
      role: 'sender',
      type: 'api',
      iat: now,
      exp: now + lifetimeSeconds,
    }),
    'test-signature',
  ].join('.');
}

function makeRequest(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): NextRequest {
  const headers = new Headers({
    host: 'localhost:3000',
    ...options.headers,
  });
  if (options.token) {
    headers.set('cookie', `bridgelet_session=${options.token}`);
  }
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  return new NextRequest(`http://localhost:3000${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function mockUpstream(status = 200, body: unknown = { accounts: [], total: 0 }): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

function lastFetchCall(): { url: string; headers: Headers; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, headers: new Headers(init.headers), init };
}

beforeAll(async () => {
  process.env['BRIDGELET_SDK_URL'] = SDK_URL;
  process.env['BRIDGELET_SDK_TOKEN'] = SHARED_SDK_TOKEN;
  vi.stubGlobal('fetch', fetchMock);

  accountsRoute = await import('./route');
  accountRoute = await import('./[id]/route');
  eventsRoute = await import('./[id]/events/route');
  claimLinkRoute = await import('./[id]/claim-link/route');
  prepareRoute = await import('./prepare/route');
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  fetchMock.mockReset();
});

describe('accounts proxy authentication', () => {
  it('returns 401 before calling the SDK for every guarded route without a session', async () => {
    const params = { params: Promise.resolve({ id: 'stub-claim-1' }) };

    expect((await accountsRoute.GET(makeRequest('/api/accounts'))).status).toBe(401);
    expect(
      (
        await accountsRoute.POST(
          makeRequest('/api/accounts', {
            method: 'POST',
            body: { fundingSource: WALLET, amount: '1', expiresIn: 86400 },
          }),
        )
      ).status,
    ).toBe(401);
    expect((await accountRoute.GET(makeRequest('/api/accounts/stub-claim-1'), params)).status).toBe(
      401,
    );
    expect(
      (await eventsRoute.GET(makeRequest('/api/accounts/stub-claim-1/events'), params)).status,
    ).toBe(401);
    expect(
      (
        await prepareRoute.POST(
          makeRequest('/api/accounts/prepare', {
            method: 'POST',
            body: { fundingSource: WALLET },
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await claimLinkRoute.POST(
          makeRequest('/api/accounts/stub-claim-1/claim-link', { method: 'POST' }),
          params,
        )
      ).status,
    ).toBe(401);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid or expired session before calling the SDK', async () => {
    const expired = makeSenderToken(WALLET, -60);

    const response = await accountsRoute.GET(makeRequest('/api/accounts', { token: expired }));

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the signed-in user token and not the shared server token', async () => {
    const token = makeSenderToken();
    mockUpstream(200, { accounts: [], total: 0 });

    const response = await accountsRoute.GET(
      makeRequest('/api/accounts?limit=10&offset=0', {
        token,
        headers: { 'x-forwarded-for': '198.51.100.10' },
      }),
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const { url, headers, init } = lastFetchCall();
    expect(url).toBe(`${SDK_URL}/accounts?limit=10&offset=0`);
    expect(init.method).toBe('GET');
    expect(headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(headers.get('authorization')).not.toContain(SHARED_SDK_TOKEN);
    expect(headers.get('x-request-id')).toBeTruthy();
    expect(JSON.stringify(init)).not.toContain(SHARED_SDK_TOKEN);
  });

  it('forwards the user token for POST accounts, prepare, id, events, and claim-link routes', async () => {
    const token = makeSenderToken();

    mockUpstream(201, { accountId: 'stub-claim-1', status: 'pending_payment' });
    const created = await accountsRoute.POST(
      makeRequest('/api/accounts', {
        method: 'POST',
        token,
        headers: { 'x-forwarded-for': '198.51.100.11' },
        body: { fundingSource: WALLET, amount: '1', expiresIn: 86400 },
      }),
    );
    expect(created.status).toBe(201);
    expect(lastFetchCall().url).toBe(`${SDK_URL}/accounts`);
    expect(lastFetchCall().headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(lastFetchCall().init.method).toBe('POST');

    fetchMock.mockReset();
    mockUpstream(200, { unsignedTxXdr: 'xdr' });
    const prepared = await prepareRoute.POST(
      makeRequest('/api/accounts/prepare', {
        method: 'POST',
        token,
        body: { fundingSource: WALLET },
      }),
    );
    expect(prepared.status).toBe(200);
    expect(lastFetchCall().url).toBe(`${SDK_URL}/accounts/prepare`);
    expect(lastFetchCall().headers.get('authorization')).toBe(`Bearer ${token}`);

    fetchMock.mockReset();
    mockUpstream(200, { accountId: 'stub-claim-1' });
    const params = { params: Promise.resolve({ id: 'stub-claim-1' }) };
    expect(
      (await accountRoute.GET(makeRequest('/api/accounts/stub-claim-1', { token }), params)).status,
    ).toBe(200);
    expect(lastFetchCall().url).toBe(`${SDK_URL}/accounts/stub-claim-1`);
    expect(lastFetchCall().headers.get('authorization')).toBe(`Bearer ${token}`);

    fetchMock.mockReset();
    mockUpstream(200, []);
    expect(
      (await eventsRoute.GET(makeRequest('/api/accounts/stub-claim-1/events', { token }), params))
        .status,
    ).toBe(200);
    expect(lastFetchCall().url).toBe(`${SDK_URL}/accounts/stub-claim-1/events`);
    expect(lastFetchCall().headers.get('authorization')).toBe(`Bearer ${token}`);

    fetchMock.mockReset();
    mockUpstream(201, { claimUrl: 'https://app.example/claim/rotated' });
    expect(
      (
        await claimLinkRoute.POST(
          makeRequest('/api/accounts/stub-claim-1/claim-link', { method: 'POST', token }),
          params,
        )
      ).status,
    ).toBe(201);
    expect(lastFetchCall().url).toBe(`${SDK_URL}/accounts/stub-claim-1/claim-link`);
    expect(lastFetchCall().headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('rejects cross-origin state-changing requests before calling the SDK', async () => {
    const token = makeSenderToken();
    const params = { params: Promise.resolve({ id: 'stub-claim-1' }) };

    const postAccounts = await accountsRoute.POST(
      makeRequest('/api/accounts', {
        method: 'POST',
        token,
        headers: { origin: 'https://evil.example' },
        body: { fundingSource: WALLET, amount: '1', expiresIn: 86400 },
      }),
    );
    expect(postAccounts.status).toBe(403);

    const rotate = await claimLinkRoute.POST(
      makeRequest('/api/accounts/stub-claim-1/claim-link', {
        method: 'POST',
        token,
        headers: { origin: 'https://evil.example' },
      }),
      params,
    );
    expect(rotate.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/accounts rate limits', () => {
  it('limits requests per IP even when the sender changes', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      mockUpstream(201, { accountId: `stub-claim-${i}` });
      const response = await accountsRoute.POST(
        makeRequest('/api/accounts', {
          method: 'POST',
          token: makeSenderToken(`GIP${'A'.repeat(52)}${i}`),
          headers: { 'x-forwarded-for': '198.51.100.200' },
          body: { amount: '1', expiresIn: 86400 },
        }),
      );
      statuses.push(response.status);
    }

    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(statuses[10]).toBe(429);
  });

  it('limits requests per session even when the IP changes', async () => {
    const token = makeSenderToken(`GSESSION${'B'.repeat(50)}`);
    const statuses: number[] = [];

    for (let i = 0; i < 11; i += 1) {
      mockUpstream(201, { accountId: `stub-session-${i}` });
      const response = await accountsRoute.POST(
        makeRequest('/api/accounts', {
          method: 'POST',
          token,
          headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
          body: { amount: '1', expiresIn: 86400 },
        }),
      );
      statuses.push(response.status);
    }

    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(statuses[10]).toBe(429);
  });
});
