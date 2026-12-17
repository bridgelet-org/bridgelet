import { describe, expect, it } from 'vitest';
import { errorProps, expiryProps, toExpiryDays } from '@/lib/analytics-props-helpers';

describe('§3.2 conditional property helpers', () => {
  it.each([1, 7, 30, 90])('keeps the %i day expiry window', (days) => {
    expect(toExpiryDays(days)).toBe(days);
  });

  it('maps never and unrecognised windows to null', () => {
    expect(expiryProps(null)).toEqual({ expiry_days: null });
    expect(expiryProps(2)).toEqual({ expiry_days: null });
  });

  it('builds error_type with a default error_code', () => {
    expect(errorProps('invalid_token')).toEqual({
      error_type: 'invalid_token',
      error_code: 'unknown',
    });
  });
});
