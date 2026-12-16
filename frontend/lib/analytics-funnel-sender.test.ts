import { describe, expect, it } from 'vitest';
import { funnelSteps } from '@/lib/analytics-kpis-claim';
import { SENDER_FUNNEL_STAGES } from '@/lib/analytics-kpis-sender';

describe('§7.1 Sender Activation Funnel', () => {
  it('computes each stage against the previous one', () => {
    const steps = funnelSteps(SENDER_FUNNEL_STAGES, { 'Page Viewed': 100, 'Send Form Started': 25 });

    expect(steps).toHaveLength(7);
    expect(steps[1]?.pctOfPrevious).toBe(25);
    expect(steps[3]?.pctOfPrevious).toBeNull();
  });
});
