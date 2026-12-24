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

  it.each([
    [
      'per-payment just under cap',
      { amountStroops: 49_999_999n },
      true,
      undefined,
    ],
    [
      'per-payment at cap',
      { amountStroops: 50_000_000n },
      true,
      undefined,
    ],
    [
      'per-payment over cap',
      { amountStroops: 50_000_001n },
      false,
      'PER_PAYMENT_LIMIT',
    ],
    [
      'daily budget just under limit',
      {
        amountStroops: 10_000_000n,
        spentTodayStroops: 40_000_000n,
        reservedStroops: 49_999_999n,
      },
      true,
      undefined,
    ],
    [
      'daily budget at limit',
      {
        amountStroops: 10_000_000n,
        spentTodayStroops: 40_000_000n,
        reservedStroops: 50_000_000n,
      },
      true,
      undefined,
    ],
    [
      'daily budget over limit',
      {
        amountStroops: 10_000_001n,
        spentTodayStroops: 40_000_000n,
        reservedStroops: 50_000_000n,
      },
      false,
      'DAILY_BUDGET',
    ],
    [
      'expiry just under maximum',
      { expiresInHours: 23.999 },
      true,
      undefined,
    ],
    ['expiry at maximum', { expiresInHours: 24 }, true, undefined],
    [
      'expiry over maximum',
      { expiresInHours: 24.0001 },
      false,
      'EXPIRY_TOO_LONG',
    ],
    ['unknown asset', { asset: 'USDC' }, false, 'ASSET_NOT_ALLOWED'],
    [
      'unknown recipient',
      { recipientEmail: 'other@example.com' },
      false,
      'RECIPIENT_NOT_ALLOWED',
    ],
  ])('checks boundary: %s', (_label, overrides, allowed, code) => {
    const decision = check(overrides as Partial<PolicyCheckInput>);
    if (allowed) {
      expect(decision).toEqual({ allowed: true, asset: 'XLM' });
    } else {
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) expect(decision.code).toBe(code);
    }
  });

  it.each([
    ['just under approval threshold', 39_999_999n, true, undefined],
    ['at approval threshold', 40_000_000n, false, 'APPROVAL_REQUIRED'],
    ['over approval threshold', 40_000_001n, false, 'APPROVAL_REQUIRED'],
  ])(
    'checks approval threshold: %s',
    (_label, amountStroops, allowed, code) => {
      const policy = makePolicy({ requireApprovalAbove: { XLM: '4' } });
      const decision = evaluatePolicy(policy, {
        amountStroops,
        asset: 'XLM',
        recipientEmail: 'recipient@example.com',
        expiresInHours: 24,
        spentTodayStroops: 0n,
        reservedStroops: 0n,
      });
      if (allowed) {
        expect(decision).toEqual({ allowed: true, asset: 'XLM' });
      } else {
        expect(decision.allowed).toBe(false);
        if (!decision.allowed) expect(decision.code).toBe(code);
      }
    },
  );

  it('accepts zero limits and refuses every positive payment', () => {
    const policy = parsePolicy({
      allowedAssets: ['XLM'],
      maxPerPayment: { XLM: '0' },
      dailyBudget: { XLM: '0' },
      maxExpiryHours: 24,
      allowedRecipients: ['recipient@example.com'],
    });
    expect(
      evaluatePolicy(policy, {
        amountStroops: 1n,
        asset: 'XLM',
        recipientEmail: 'recipient@example.com',
        expiresInHours: 24,
        spentTodayStroops: 0n,
        reservedStroops: 0n,
      }),
    ).toMatchObject({ allowed: false, code: 'PER_PAYMENT_LIMIT' });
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

  it('uses default rate limits and supports configured per-tool limits', () => {
    const defaults = makePolicy();
    expect(defaults.rateLimits.get('create_payment')).toEqual({
      maxCalls: 10,
      windowMs: 60 * 60 * 1000,
    });

    const configured = makePolicy({
      rateLimits: {
        create_payment: { maxCalls: 2, windowMs: 500 },
        resend_claim_email: { maxPerHour: 4 },
        list_payments: 7,
      },
    });
    expect(configured.rateLimits.get('create_payment')).toEqual({
      maxCalls: 2,
      windowMs: 500,
    });
    expect(configured.rateLimits.get('resend_claim_email')).toEqual({
      maxCalls: 4,
      windowMs: 60 * 60 * 1000,
    });
    expect(configured.rateLimits.get('list_payments')).toEqual({
      maxCalls: 7,
      windowMs: 60 * 60 * 1000,
    });

    expect(makePolicy({ rateLimits: {} }).rateLimits.size).toBe(0);
  });

  it.each([
    [],
    { unknown_tool: 1 },
    { create_payment: 0 },
    { create_payment: { maxCalls: 0 } },
    { create_payment: { maxCalls: 1.5 } },
    { create_payment: { maxCalls: 2, windowMs: 0 } },
    { create_payment: 'ten' },
  ])('rejects malformed rate limits %#', (rateLimits) => {
    expect(() => makePolicy({ rateLimits })).toThrow(PolicyError);
  });
});
