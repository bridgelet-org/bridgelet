import { describe, expect, it } from 'vitest';
import {
  claimConversionRate,
  END_TO_END_FUNNEL_STAGES,
  funnelSteps,
  medianTimeToClaimMs,
  RECIPIENT_FUNNEL_STAGES,
} from '@/lib/analytics-kpis-claim';

describe('recipient and end-to-end funnels', () => {
  it('keeps both funnels ending at Claim Succeeded', () => {
    expect(RECIPIENT_FUNNEL_STAGES.at(-1)).toBe('Claim Succeeded');
    expect(END_TO_END_FUNNEL_STAGES.at(-1)).toBe('Claim Succeeded');
  });

  it('reports zero counts for missing stages', () => {
    expect(funnelSteps(END_TO_END_FUNNEL_STAGES, {}).map((s) => s.count)).toEqual([0, 0, 0, 0]);
  });
});

describe('CCR and Time to Claim', () => {
  it('computes CCR and handles no verified claims', () => {
    expect(claimConversionRate(4, 3)).toBe(75);
    expect(claimConversionRate(0, 0)).toBeNull();
  });

  it('takes the median and drops negative durations', () => {
    expect(
      medianTimeToClaimMs([
        { createdAt: 0, claimedAt: 10 },
        { createdAt: 0, claimedAt: 30 },
        { createdAt: 50, claimedAt: 0 },
      ]),
    ).toBe(20);
    expect(medianTimeToClaimMs([])).toBeNull();
  });
});
