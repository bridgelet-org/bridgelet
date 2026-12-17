import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '@/lib/analytics';
import { emitClaimErrorDisplayed } from '@/lib/error-displayed-claim';

describe('recipient-side Error Displayed emitters', () => {
  const spy = vi.spyOn(analytics, 'errorDisplayed').mockImplementation(() => {});
  beforeEach(() => spy.mockClear());

  it.each(['expired_token', 'already_claimed', 'invalid_wallet_address', 'transaction_failed'] as const)(
    'emits the exact error_type %s',
    (errorType) => {
      emitClaimErrorDisplayed(errorType, 'claim_landing', 'claim-1');

      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ journey: 'recipient', errorType, claimId: 'claim-1' }),
      );
    },
  );
});
