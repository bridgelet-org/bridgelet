import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '@/lib/analytics';
import { setAnalyticsConsent } from '@/lib/analytics-consent';

function sentPayload(): Record<string, unknown> {
  const plausible = vi.fn();
  window.plausible = plausible;
  analytics.sendFormViewed();
  return plausible.mock.calls[0]?.[1]?.props;
}

describe('§3.1 base payload: identity, journey, time and platform', () => {
  beforeEach(() => setAnalyticsConsent('granted'));
  afterEach(() => {
    delete window.plausible;
    vi.unstubAllEnvs();
  });

  it('sends a session_id that is stable within the session', () => {
    const first = sentPayload().session_id;
    expect(first).toEqual(expect.any(String));
    expect(first).not.toBe('');
    expect(sentPayload().session_id).toBe(first);
  });

  it('sends the journey of the event', () => {
    expect(sentPayload().journey).toBe('sender');
  });

  it('sends an ISO 8601 timestamp', () => {
    const { timestamp } = sentPayload();
    expect(new Date(timestamp as string).toISOString()).toBe(timestamp);
  });

  it('sends platform "web"', () => {
    expect(sentPayload().platform).toBe('web');
  });
});
