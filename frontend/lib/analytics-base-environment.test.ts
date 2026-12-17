import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '@/lib/analytics';
import { setAnalyticsConsent } from '@/lib/analytics-consent';

function sentPayload(): Record<string, unknown> {
  const plausible = vi.fn();
  window.plausible = plausible;
  analytics.sendFormViewed();
  return plausible.mock.calls[0]?.[1]?.props;
}

describe('§3.1 base payload: network and device', () => {
  beforeEach(() => setAnalyticsConsent('granted'));
  afterEach(() => {
    delete window.plausible;
    vi.unstubAllEnvs();
  });

  it.each([
    ['stellar-testnet', 'testnet'],
    ['stellar-mainnet', 'mainnet'],
  ])('reports network for %s', (configured, expected) => {
    vi.stubEnv('NEXT_PUBLIC_CRYPTO_NETWORK', configured);
    expect(sentPayload().network).toBe(expected);
  });

  it('sends the raw user agent', () => {
    expect(sentPayload().user_agent).toBe(navigator.userAgent);
  });

  it('sends a device_type from the spec set', () => {
    expect(['mobile', 'tablet', 'desktop']).toContain(sentPayload().device_type);
  });

  it('sends referrer as the referring URL or null', () => {
    expect(sentPayload().referrer).toBe(document.referrer || null);
  });
});
