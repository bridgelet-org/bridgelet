import { describe, expect, it } from 'vitest';
import { usdEquivalent } from '@/lib/xlm-price';

describe('usdEquivalent', () => {
  it('treats USDC as dollars', () => {
    expect(usdEquivalent(12.5, 'USDC')).toBe(12.5);
  });

  it('is undefined without a cached XLM rate or a positive amount', () => {
    expect(usdEquivalent(10, 'XLM')).toBeUndefined();
    expect(usdEquivalent(0, 'USDC')).toBeUndefined();
  });
});
