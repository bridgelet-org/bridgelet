import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createWallet: vi.fn(),
}));

vi.mock('smart-account-kit', () => ({
  SmartAccountKit: class {
    createWallet = mocks.createWallet;
  },
  IndexedDBStorage: class {},
}));

const VALID_C = 'C' + 'A'.repeat(55);

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => {
        const key = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
        return key ? headers[key] : null;
      },
    },
    json: async () => body,
  } as unknown as Response;
}

function configureKit() {
  vi.stubEnv('NEXT_PUBLIC_PASSKEY_CLAIM_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL', 'https://rpc.test');
  vi.stubEnv('NEXT_PUBLIC_SMART_ACCOUNT_NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
  vi.stubEnv('NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH', 'a'.repeat(64));
  vi.stubEnv('NEXT_PUBLIC_SMART_ACCOUNT_WEBAUTHN_VERIFIER_ADDRESS', VALID_C);
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  mocks.createWallet.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  configureKit();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('passkey claim config', () => {
  it('accepts only a valid C... smart-account address', async () => {
    const { isSmartAccountAddress } = await import('./passkey-claim');
    expect(isSmartAccountAddress(VALID_C)).toBe(true);
    expect(isSmartAccountAddress('G' + 'A'.repeat(55))).toBe(false);
    expect(isSmartAccountAddress('Cshort')).toBe(false);
    expect(isSmartAccountAddress(undefined)).toBe(false);
  });

  it('reads and validates the public kit configuration', async () => {
    const { getPasskeyClaimConfig } = await import('./passkey-claim');
    expect(getPasskeyClaimConfig()).toMatchObject({
      rpcUrl: 'https://rpc.test',
      accountWasmHash: 'a'.repeat(64),
      webauthnVerifierAddress: VALID_C,
    });
  });

  it('returns null when any required kit setting is malformed', async () => {
    vi.stubEnv('NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL', 'not-a-url');
    const { getPasskeyClaimConfig } = await import('./passkey-claim');
    expect(getPasskeyClaimConfig()).toBeNull();
  });

  it('requires an HTTPS RPC URL because smart-account-kit rejects HTTP', async () => {
    vi.stubEnv('NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL', 'http://localhost:8000/rpc');
    const { getPasskeyClaimConfig } = await import('./passkey-claim');
    expect(getPasskeyClaimConfig()).toBeNull();
  });
});

describe('createPasskeySmartAccount', () => {
  it('creates the account with autoSubmit off and relays only { func, auth }', async () => {
    mocks.createWallet.mockResolvedValue({
      contractId: VALID_C,
      relayerPayload: { func: 'AAAA', auth: ['BBBB'] },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: true }, 201));

    const { createPasskeySmartAccount } = await import('./passkey-claim');
    await expect(createPasskeySmartAccount('claim-token')).resolves.toEqual({
      address: VALID_C,
    });

    expect(mocks.createWallet).toHaveBeenCalledWith(
      'Bridgelet',
      'Bridgelet recipient',
      expect.objectContaining({ autoSubmit: false }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/claims/smart-account/relay');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      claimToken: 'claim-token',
      func: 'AAAA',
      auth: ['BBBB'],
    });
  });

  it('maps a cancelled WebAuthn prompt to a cancellation error', async () => {
    mocks.createWallet.mockRejectedValue(
      Object.assign(new Error('The operation either timed out or was not allowed.'), {
        name: 'NotAllowedError',
      }),
    );
    const { createPasskeySmartAccount, PasskeyClaimError } = await import('./passkey-claim');
    await expect(createPasskeySmartAccount('claim-token')).rejects.toMatchObject({
      name: 'PasskeyClaimError',
      code: 'cancelled',
    });
    await expect(createPasskeySmartAccount('claim-token')).rejects.toBeInstanceOf(
      PasskeyClaimError,
    );
  });

  it('maps an unreachable RPC to rpc_unreachable', async () => {
    mocks.createWallet.mockRejectedValue(new TypeError('Failed to fetch'));
    const { createPasskeySmartAccount } = await import('./passkey-claim');
    await expect(createPasskeySmartAccount('claim-token')).rejects.toMatchObject({
      code: 'rpc_unreachable',
    });
  });

  it('maps a relay 429 to rate_limited with Retry-After and does not retry', async () => {
    mocks.createWallet.mockResolvedValue({
      contractId: VALID_C,
      relayerPayload: { func: 'AAAA', auth: ['BBBB'] },
    });
    fetchMock.mockResolvedValue(jsonResponse({ error: { code: 'RATE_LIMITED' } }, 429, { 'Retry-After': '17' }));

    const { createPasskeySmartAccount } = await import('./passkey-claim');
    await expect(createPasskeySmartAccount('claim-token')).rejects.toMatchObject({
      code: 'rate_limited',
      retryAfter: 17,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps a refused sponsorship to sponsorship_refused', async () => {
    mocks.createWallet.mockResolvedValue({
      contractId: VALID_C,
      relayerPayload: { func: 'AAAA', auth: ['BBBB'] },
    });
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'SPONSORSHIP_REFUSED', message: 'no' } }, 400),
    );

    const { createPasskeySmartAccount } = await import('./passkey-claim');
    await expect(createPasskeySmartAccount('claim-token')).rejects.toMatchObject({
      code: 'sponsorship_refused',
    });
  });
});
