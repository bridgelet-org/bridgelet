import { describe, expect, it } from 'vitest';
import {
  evaluatePolicy,
  parsePolicy,
  PolicyError,
  PolicyCheckInput,
} from '../src/policy.js';
import { makePolicy } from './helpers.js';

function check(overrides: Partial<PolicyCheckInput> = {}) {
  return evaluatePolicy(makePolicy(), {
    amountStroops: 10_000_000n,
    asset: 'XLM',
    recipientEmail: 'recipient@example.com',
    expiresInHours: 24,
    spentTodayStroops: 0n,
    reservedStroops: 0n,
    ...overrides,
  });
}

describe('policy rules', () => {
  it('accepts amounts just under and exactly at each limit', () => {
    expect(
      check({
        amountStroops: 49_999_999n,
        spentTodayStroops: 0n,
      }),
    ).toEqual({ allowed: true, asset: 'XLM' });

    expect(check({ amountStroops: 50_000_000n })).toEqual({
      allowed: true,
      asset: 'XLM',
    });

    expect(
      check({
        amountStroops: 10_000_000n,
        spentTodayStroops: 40_000_000n,
        reservedStroops: 50_000_000n,
      }),
    ).toEqual({ allowed: true, asset: 'XLM' });
  });

  it.each([
    ['over per-payment cap', { amountStroops: 50_000_001n }, 'PER_PAYMENT_LIMIT'],
    [
      'over daily budget',
      {
        amountStroops: 10_000_001n,
        spentTodayStroops: 40_000_000n,
        reservedStroops: 50_000_000n,
      },
      'DAILY_BUDGET',
    ],
    ['unknown asset', { asset: 'USDC' }, 'ASSET_NOT_ALLOWED'],
    [
      'unknown recipient',
      { recipientEmail: 'other@example.com' },
      'RECIPIENT_NOT_ALLOWED',
    ],
    ['expiry too long', { expiresInHours: 24.0001 }, 'EXPIRY_TOO_LONG'],
  ])('refuses %s', (_label, overrides, code) => {
    const decision = check(overrides as Partial<PolicyCheckInput>);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe(code);
  });

  it('accepts exact email and domain allowlist entries case-insensitively', () => {
    const policy = makePolicy({
      allowedRecipients: ['Exact@Example.com', 'partner.org', '*@friends.net'],
    });
    const base = {
      amountStroops: 10_000_000n,
      asset: 'XLM',
      expiresInHours: 1,
      spentTodayStroops: 0n,
      reservedStroops: 0n,
    };

    expect(evaluatePolicy(policy, { ...base, recipientEmail: 'exact@example.com' }).allowed).toBe(true);
    expect(evaluatePolicy(policy, { ...base, recipientEmail: 'a@partner.org' }).allowed).toBe(true);
    expect(evaluatePolicy(policy, { ...base, recipientEmail: 'a@friends.net' }).allowed).toBe(true);
    expect(evaluatePolicy(policy, { ...base, recipientEmail: 'a@other.org' }).allowed).toBe(false);
  });

  it('fails closed when recipient allowlist is empty', () => {
    const policy = makePolicy({ allowedRecipients: [] });
    const decision = evaluatePolicy(policy, {
      amountStroops: 10_000_000n,
      asset: 'XLM',
      recipientEmail: 'recipient@example.com',
      expiresInHours: 1,
      spentTodayStroops: 0n,
      reservedStroops: 0n,
    });
    expect(decision).toMatchObject({
      allowed: false,
      code: 'RECIPIENT_NOT_ALLOWED',
    });
  });

  it('fails closed when allowed assets are empty', () => {
    const empty = parsePolicy({
      allowedAssets: [],
      maxPerPayment: {},
      dailyBudget: {},
      maxExpiryHours: 24,
      allowedRecipients: ['recipient@example.com'],
    });
    const refused = evaluatePolicy(empty, {
      amountStroops: 1n,
      asset: 'XLM',
      recipientEmail: 'recipient@example.com',
      expiresInHours: 1,
      spentTodayStroops: 0n,
      reservedStroops: 0n,
    });
    expect(refused).toMatchObject({
      allowed: false,
      code: 'ASSET_NOT_ALLOWED',
    });
  });
});

describe('policy parsing', () => {
  it('requires limits for every allowed asset', () => {
    expect(() =>
      parsePolicy({
        allowedAssets: ['XLM'],
        maxPerPayment: {},
        dailyBudget: { XLM: '10' },
        maxExpiryHours: 24,
        allowedRecipients: [],
      }),
    ).toThrow(PolicyError);
  });

  it.each([
    null,
    [],
    {},
    {
      allowedAssets: ['XLM'],
      maxPerPayment: { XLM: 5 },
      dailyBudget: { XLM: '10' },
      maxExpiryHours: 24,
      allowedRecipients: [],
    },
    {
      allowedAssets: ['XLM'],
      maxPerPayment: { XLM: '5' },
      dailyBudget: { XLM: '10' },
      maxExpiryHours: 0,
      allowedRecipients: [],
    },
    {
      allowedAssets: ['XLM'],
      maxPerPayment: { XLM: '5' },
      dailyBudget: { XLM: '10' },
      maxExpiryHours: 24,
      allowedRecipients: ['not an email or domain'],
    },
  ])('rejects malformed policy %#', (raw) => {
    expect(() => parsePolicy(raw)).toThrow(PolicyError);
  });
});
