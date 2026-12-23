import { describe, expect, it } from 'vitest';
import {
  AmountError,
  canonicalizeAsset,
  formatStroops,
  parseAmountToStroops,
  parseAsset,
  parseDecimalToStroops,
} from '../src/amount.js';

describe('amounts', () => {
  it('parses decimal strings into integer stroops without floating point', () => {
    expect(parseAmountToStroops('1')).toBe(10_000_000n);
    expect(parseAmountToStroops('0.0000001')).toBe(1n);
    expect(parseAmountToStroops('123456789.1234567')).toBe(1_234_567_891_234_567n);
  });

  it.each([
    '',
    '0',
    '0.0000000',
    '-1',
    '+1',
    '1e3',
    '1.12345678',
    '.5',
    '1.',
    '01',
    ' 1',
    '1 ',
    'NaN',
    'Infinity',
  ])('rejects invalid amount %j', (amount) => {
    expect(() => parseAmountToStroops(amount)).toThrow(AmountError);
  });

  it('formats stroops back to a canonical decimal string', () => {
    expect(formatStroops(10_000_000n)).toBe('1');
    expect(formatStroops(15_000_000n)).toBe('1.5');
    expect(formatStroops(1_234_567_891_234_567n)).toBe('123456789.1234567');
  });

  it('allows zero only for Horizon balance parsing', () => {
    expect(parseDecimalToStroops('0.0000000')).toBe(0n);
    expect(() => parseAmountToStroops('0.0000000')).toThrow(AmountError);
  });
});

describe('assets', () => {
  it('normalizes native aliases', () => {
    expect(canonicalizeAsset('XLM')).toBe('XLM');
    expect(canonicalizeAsset('native')).toBe('XLM');
    expect(parseAsset('native').isNative).toBe(true);
  });

  it('parses issued assets exactly', () => {
    const issuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    expect(canonicalizeAsset(`USDC:${issuer}`)).toBe(`USDC:${issuer}`);
    expect(parseAsset(`USDC:${issuer}`)).toMatchObject({
      canonical: `USDC:${issuer}`,
      code: 'USDC',
      issuer,
      isNative: false,
    });
  });

  it.each([
    '',
    'usdc',
    'USDC:',
    ':GISSUER',
    'TOOLONGASSETCODE1:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    'USDC:not-a-key',
    'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5:extra',
  ])('rejects invalid asset %j', (asset) => {
    expect(() => parseAsset(asset)).toThrow(AmountError);
  });
});
