import { describe, expect, it } from 'vitest';
import {
  expiryRate,
  reclaimRate,
  senderActivationRate,
  shareMethodDistribution,
} from '@/lib/analytics-kpis-sender';

describe('sender-side KPIs', () => {
  it('computes expiry and reclaim rates, or null without a denominator', () => {
    expect(expiryRate(1, 4)).toBe(25);
    expect(reclaimRate(1, 2)).toBe(50);
    expect(expiryRate(0, 0)).toBeNull();
    expect(reclaimRate(0, 0)).toBeNull();
  });

  it('counts unique ids for sender activation', () => {
    expect(senderActivationRate(['a', 'a'], ['a', 'b', 'b'])).toBe(50);
  });

  it('splits share methods by percentage', () => {
    expect(shareMethodDistribution(['sms', 'sms', 'email', 'qr_code'])).toEqual({
      sms: 50,
      email: 25,
      whatsapp: 0,
      qr_code: 25,
    });
  });
});
