import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '@/lib/analytics';
import { emitNetworkErrorDisplayed, NETWORK_ERROR_TRIGGERS } from '@/lib/error-displayed-network';

describe('network, wallet and unknown Error Displayed emitters', () => {
  const spy = vi.spyOn(analytics, 'errorDisplayed').mockImplementation(() => {});
  beforeEach(() => spy.mockClear());

  it.each(['network_unavailable', 'wallet_connection_failed', 'unknown'] as const)(
    'emits %s with its journey',
    (errorType) => {
      emitNetworkErrorDisplayed(errorType, 'send_form');

      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ errorType, journey: NETWORK_ERROR_TRIGGERS[errorType].journey }),
      );
    },
  );
});
