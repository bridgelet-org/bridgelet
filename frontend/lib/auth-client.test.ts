import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSignFreighterTransaction = vi.fn();

vi.mock('@/lib/wallet', () => ({
  signFreighterTransaction: (...args: unknown[]) => mockSignFreighterTransaction(...args),
}));

import { signInWithWallet, signOut } from '@/lib/auth-client';

const ADDRESS_A = 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI';
const ADDRESS_B = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('auth-client', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    mockSignFreighterTransaction.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs out an existing session when the wallet address changes', async () => {
    const calls: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: true, address: ADDRESS_A });
      }
      if (url === '/api/auth/sign-out') {
        return jsonResponse({ ok: true });
      }
      if (url === '/api/auth/challenge') {
        return jsonResponse({ challenge: 'challenge', expiresAt: '2030-01-01T00:00:00.000Z' });
      }
      if (url === '/api/auth/verify') {
        return jsonResponse({ address: ADDRESS_B, expiresAt: '2030-01-01T00:00:00.000Z' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    mockSignFreighterTransaction.mockResolvedValue({
      signedTxXdr: 'signed-challenge',
      signerAddress: ADDRESS_B,
      networkPassphrase: 'Test SDF Network ; September 2015',
    });

    const session = await signInWithWallet(ADDRESS_B);

    expect(session.address).toBe(ADDRESS_B);
    expect(calls).toEqual([
      '/api/auth/session',
      '/api/auth/sign-out',
      '/api/auth/challenge',
      '/api/auth/verify',
    ]);
  });

  it('rejects when Freighter signs with a different address and skips verify', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/session') {
        return jsonResponse({ authenticated: false, address: null });
      }
      if (url === '/api/auth/challenge') {
        return jsonResponse({ challenge: 'challenge', expiresAt: '2030-01-01T00:00:00.000Z' });
      }
      if (url === '/api/auth/verify') {
        return jsonResponse({ address: ADDRESS_B, expiresAt: '2030-01-01T00:00:00.000Z' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    mockSignFreighterTransaction.mockResolvedValue({
      signedTxXdr: 'signed-challenge',
      signerAddress: ADDRESS_B,
      networkPassphrase: 'Test SDF Network ; September 2015',
    });

    await expect(signInWithWallet(ADDRESS_A)).rejects.toThrow(/wallet changed/i);

    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain('/api/auth/verify');
  });

  it('posts to the sign-out route', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));

    await signOut();

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/sign-out', { method: 'POST' });
  });
});
