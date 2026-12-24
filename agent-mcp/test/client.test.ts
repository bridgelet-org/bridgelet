import {
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  BridgeletApiError,
  BridgeletClient,
} from '../src/bridgelet-client.js';
import {
  jsonResponse,
  makeChallenge,
  parseRequestBody,
  requestHeaders,
  requestUrl,
} from './helpers.js';

function createHarness(options: { tokenTtlMs?: number; getResponse?: (attempt: number) => Response } = {}) {
  const keypair = Keypair.random();
  let nowMs = 1_700_000_000_000;
  let verifyCount = 0;
  let challengeCount = 0;
  let getCount = 0;
  const issuedTokens: string[] = [];
  const tokenTtlMs = options.tokenTtlMs ?? 3_600_000;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = requestUrl(input);
    if (url === 'http://sdk.test/auth/challenge') {
      challengeCount += 1;
      const body = parseRequestBody(init);
      expect(body).toEqual({ address: keypair.publicKey() });
      return jsonResponse({
        challenge: makeChallenge(keypair),
        expiresAt: new Date(nowMs + 300_000).toISOString(),
      });
    }
    if (url === 'http://sdk.test/auth/verify') {
      verifyCount += 1;
      const body = parseRequestBody(init);
      expect(body['address']).toBe(keypair.publicKey());
      const signed = String(body['signedChallenge']);
      const tx = TransactionBuilder.fromXdr(signed, Networks.TESTNET);
      expect(tx).toBeInstanceOf(Transaction);
      expect(tx.signatures.length).toBeGreaterThan(0);
      expect(
        keypair.verify(
          (tx as Transaction).hash(),
          (tx as Transaction).signatures[0]!.signature,
        ),
      ).toBe(true);
      const token = `sender-token-${verifyCount}`;
      issuedTokens.push(token);
      return jsonResponse({
        token,
        expiresAt: new Date(nowMs + tokenTtlMs).toISOString(),
      });
    }
    if (url.startsWith('http://sdk.test/accounts?')) {
      getCount += 1;
      if (options.getResponse) return options.getResponse(getCount);
      return jsonResponse({ accounts: [], total: 0 });
    }
    throw new Error(`Unexpected request ${url}`);
  };

  const client = new BridgeletClient({
    baseUrl: 'http://sdk.test/',
    networkPassphrase: Networks.TESTNET,
    keypair,
    fetchImpl,
    now: () => nowMs,
    refreshMarginMs: 60_000,
  });

  return {
    client,
    keypair,
    get counters() {
      return { challengeCount, verifyCount, getCount };
    },
    get issuedTokens() {
      return issuedTokens;
    },
    advance(ms: number) {
      nowMs += ms;
    },
    get nowMs() {
      return nowMs;
    },
  };
}

describe('BridgeletClient authentication', () => {
  it('signs the challenge and reuses the cached sender token', async () => {
    const harness = createHarness();
    await harness.client.listAccounts();
    expect(harness.counters.verifyCount).toBe(1);

    harness.advance(1_000_000);
    await harness.client.listAccounts();
    expect(harness.counters.verifyCount).toBe(1);
    expect(harness.counters.challengeCount).toBe(1);
  });

  it('refreshes the token shortly before it expires', async () => {
    const harness = createHarness({ tokenTtlMs: 3_600_000 });
    await harness.client.listAccounts();
    expect(harness.counters.verifyCount).toBe(1);

    harness.advance(3_600_000 - 61_000);
    await harness.client.listAccounts();
    expect(harness.counters.verifyCount).toBe(1);

    harness.advance(2_000);
    await harness.client.listAccounts();
    expect(harness.counters.verifyCount).toBe(2);
  });

  it('re-signs in once after a 401 and retries the request once', async () => {
    const harness = createHarness({
      getResponse: (attempt) =>
        attempt === 1
          ? jsonResponse({ error: 'expired' }, 401)
          : jsonResponse({ accounts: [], total: 0 }),
    });

    await expect(harness.client.listAccounts()).resolves.toEqual({
      accounts: [],
      total: 0,
    });
    expect(harness.counters.getCount).toBe(2);
    expect(harness.counters.verifyCount).toBe(2);
    expect(harness.issuedTokens).toEqual(['sender-token-1', 'sender-token-2']);
  });

  it('does not loop when the retried request is also unauthorized', async () => {
    const harness = createHarness({
      getResponse: () => jsonResponse({ error: 'unauthorized' }, 401),
    });

    await expect(harness.client.listAccounts()).rejects.toMatchObject({
      name: 'BridgeletApiError',
      status: 401,
    });
    expect(harness.counters.getCount).toBe(2);
    expect(harness.counters.verifyCount).toBe(2);
  });

  it('passes the bearer token on authorized requests', async () => {
    const keypair = Keypair.random();
    let seenAuth = '';
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/auth/challenge')) {
        return jsonResponse({
          challenge: makeChallenge(keypair),
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/verify')) {
        return jsonResponse({
          token: 'sender-token',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      seenAuth = requestHeaders(init).get('Authorization') ?? '';
      return jsonResponse({ accounts: [], total: 0 });
    };
    const client = new BridgeletClient({
      baseUrl: 'http://sdk.test',
      networkPassphrase: Networks.TESTNET,
      keypair,
      fetchImpl,
    });
    await client.listAccounts();
    expect(seenAuth).toBe('Bearer sender-token');
  });

  it('maps SDK error responses without exposing arbitrary response bodies', async () => {
    const keypair = Keypair.random();
    let challengeCreated = false;
    const fetchImpl: typeof fetch = async (input) => {
      if (!challengeCreated) {
        challengeCreated = true;
        return jsonResponse({
          challenge: makeChallenge(keypair),
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }
      if (requestUrl(input).endsWith('/auth/verify')) {
        return jsonResponse({
          token: 'token',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      return jsonResponse(
        {
          statusCode: 500,
          error: 'Internal Server Error',
          message:
            'boom https://app.test/claim/eyJhbGciOiJIUzI1NiJ9.eyJjbGFpbSI6MX0.sig eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZ2VudCJ9.sig',
        },
        500,
      );
    };
    const client = new BridgeletClient({
      baseUrl: 'http://sdk.test',
      networkPassphrase: Networks.TESTNET,
      keypair,
      fetchImpl,
    });

    const error = await client.listAccounts().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BridgeletApiError);
    expect(error).toMatchObject({
      name: 'BridgeletApiError',
      status: 500,
      message: 'List payments failed (HTTP 500)',
    });
    expect(String(error)).not.toContain('boom');
    expect(String(error)).not.toContain('/claim/');
    expect(String(error)).not.toContain('eyJ');
    expect((error as Error).message.length).toBeLessThan(80);
  });

  it('rotates a claim link with an authenticated POST and no request body', async () => {
    const keypair = Keypair.random();
    let rotateMethod = '';
    let rotateAuth = '';
    let rotateBody: RequestInit['body'] | undefined;
    const rotated = 'https://app.test/claim/eyJhbGciOiJIUzI1NiJ9.eyJyZXNlbmQiOjF9.new';
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url === 'http://sdk.test/auth/challenge') {
        return jsonResponse({
          challenge: makeChallenge(keypair),
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }
      if (url === 'http://sdk.test/auth/verify') {
        return jsonResponse({
          token: 'sender-token',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      if (url === 'http://sdk.test/accounts/acc-1/claim-link') {
        rotateMethod = init?.method ?? '';
        rotateAuth = requestHeaders(init).get('Authorization') ?? '';
        rotateBody = init?.body;
        expect(parseRequestBody(init)).toEqual({});
        return jsonResponse({ claimUrl: rotated });
      }
      throw new Error(`Unexpected request ${url}`);
    };
    const client = new BridgeletClient({
      baseUrl: 'http://sdk.test',
      networkPassphrase: Networks.TESTNET,
      keypair,
      fetchImpl,
    });

    await expect(client.rotateClaimLink('acc-1')).resolves.toEqual({
      claimUrl: rotated,
    });
    expect(rotateMethod).toBe('POST');
    expect(rotateAuth).toBe('Bearer sender-token');
    expect(rotateBody).toBeUndefined();
  });

  it('rejects an invalid rotated claim-link response without echoing raw content', async () => {
    const keypair = Keypair.random();
    const fetchImpl: typeof fetch = async (input) => {
      const url = requestUrl(input);
      if (url === 'http://sdk.test/auth/challenge') {
        return jsonResponse({
          challenge: makeChallenge(keypair),
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }
      if (url === 'http://sdk.test/auth/verify') {
        return jsonResponse({
          token: 'sender-token',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      return jsonResponse({
        claimUrl: '',
        leaked: 'https://app.test/claim/secret?token=eyJabc.def.ghi',
      });
    };
    const client = new BridgeletClient({
      baseUrl: 'http://sdk.test',
      networkPassphrase: Networks.TESTNET,
      keypair,
      fetchImpl,
    });

    const error = await client
      .rotateClaimLink('acc-1')
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      name: 'BridgeletApiError',
      status: 502,
      message: 'Bridgelet SDK returned an invalid claim link',
    });
    expect(String(error)).not.toContain('/claim/');
    expect(String(error)).not.toContain('leaked');
  });
});
