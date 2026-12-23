import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { parsePolicy, Policy } from '../src/policy.js';

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function makeChallenge(agent: Keypair, network = Networks.TESTNET): string {
  const nonce = 'a'.repeat(64);
  const now = Math.floor(Date.now() / 1000);
  return new TransactionBuilder(new Account(agent.publicKey(), '-1'), {
    fee: BASE_FEE,
    networkPassphrase: network,
    timebounds: { minTime: now, maxTime: now + 300 },
  })
    .addOperation(
      Operation.manageData({
        name: 'bridgelet.io auth',
        value: Buffer.from(nonce, 'utf8'),
        source: agent.publicKey(),
      }),
    )
    .build()
    .toXDR();
}

export function makePolicy(overrides: Record<string, unknown> = {}): Policy {
  return parsePolicy({
    allowedAssets: ['XLM'],
    maxPerPayment: { XLM: '5' },
    dailyBudget: { XLM: '10' },
    maxExpiryHours: 24,
    allowedRecipients: ['recipient@example.com'],
    ...overrides,
  });
}

export function parseRequestBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(init.body);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return { raw: init.body };
  }
}

export function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function requestHeaders(init?: RequestInit): Headers {
  return new Headers(init?.headers);
}
