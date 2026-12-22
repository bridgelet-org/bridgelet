import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeletApiError } from '@/lib/create-bridgelet-client';
import {
  VarialSenderSigningError,
  isVarialSenderSigningEnabled,
  isPrepareUnavailableError,
  isUserRejectedSigningError,
  toCreateAccountRequestWithVarialSignature,
  tryVarialSenderSigning,
} from '@/lib/varial-sender-signing';

vi.mock('@/lib/wallet', () => ({
  isVarialTransactionSigningAvailable: vi.fn(),
  signVarialTransaction: vi.fn(),
}));

import {
  isVarialTransactionSigningAvailable,
  signVarialTransaction,
} from '@/lib/wallet';

const PAYLOAD = {
  fundingSource: 'G' + 'A'.repeat(55),
  recovery_address: 'G' + 'A'.repeat(55),
  amount: '10',
  expiresIn: 86400,
};

describe('varial-sender-signing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // These tests exercise the experiment when it is enabled; the flag-specific
    // tests below flip it off. See issue #766 (default is now disabled).
    process.env.NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING = 'true';
    vi.mocked(isVarialTransactionSigningAvailable).mockReturnValue(true);
  });

  it('defaults the experiment feature flag to disabled (no prepare request on the default path)', () => {
    delete process.env.NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING;
    expect(isVarialSenderSigningEnabled()).toBe(false);
  });

  it('enables the experiment when the feature flag is truthy', () => {
    process.env.NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING = 'true';
    expect(isVarialSenderSigningEnabled()).toBe(true);
    process.env.NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING = '1';
    expect(isVarialSenderSigningEnabled()).toBe(true);
  });

  it('disables the experiment when the feature flag is off', () => {
    process.env.NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING = 'false';
    expect(isVarialSenderSigningEnabled()).toBe(false);
  });

  it('never calls prepare when the feature flag is disabled', async () => {
    delete process.env.NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING;
    const client = { prepareAccountTransaction: vi.fn() };
    await expect(tryVarialSenderSigning(client, PAYLOAD)).resolves.toEqual({
      mode: 'backend',
      reason: 'feature-flag-disabled',
    });
    expect(client.prepareAccountTransaction).not.toHaveBeenCalled();
  });

  it('detects prepare-unavailable API statuses', () => {
    expect(isPrepareUnavailableError(new BridgeletApiError({}, 404))).toBe(true);
    expect(isPrepareUnavailableError(new BridgeletApiError({}, 501))).toBe(true);
    expect(isPrepareUnavailableError(new BridgeletApiError({}, 500))).toBe(false);
  });

  it('detects Varial user rejection messages', () => {
    expect(isUserRejectedSigningError(new Error('User rejected the request'))).toBe(true);
    expect(isUserRejectedSigningError(new Error('network failed'))).toBe(false);
  });

  it('returns varial-client mode when prepare and sign succeed', async () => {
    const client = {
      prepareAccountTransaction: vi.fn().mockResolvedValue({ unsignedTxXdr: 'AAAA_UNSIGNED' }),
    };
    vi.mocked(signVarialTransaction).mockResolvedValue({
      signedTxXdr: 'AAAA_SIGNED',
      signerAddress: PAYLOAD.fundingSource,
      networkPassphrase: 'Test SDF Network ; September 2015',
    });

    const result = await tryVarialSenderSigning(client, PAYLOAD);

    expect(result.mode).toBe('varial-client');
    if (result.mode === 'varial-client') {
      expect(result.signed.signedTxXdr).toBe('AAAA_SIGNED');
      expect(
        toCreateAccountRequestWithVarialSignature(PAYLOAD, result.signed).signingMode,
      ).toBe('varial-client');
    }
  });

  it('falls back to backend when prepare is unavailable', async () => {
    const client = {
      prepareAccountTransaction: vi
        .fn()
        .mockRejectedValue(new BridgeletApiError({ message: 'not found' }, 404)),
    };

    await expect(tryVarialSenderSigning(client, PAYLOAD)).resolves.toEqual({
      mode: 'backend',
      reason: 'prepare-unavailable',
    });
  });

  it('falls back to backend when Varial signing API is unavailable', async () => {
    vi.mocked(isVarialTransactionSigningAvailable).mockReturnValue(false);
    const client = {
      prepareAccountTransaction: vi.fn(),
    };

    await expect(tryVarialSenderSigning(client, PAYLOAD)).resolves.toEqual({
      mode: 'backend',
      reason: 'varial-signing-unavailable',
    });
    expect(client.prepareAccountTransaction).not.toHaveBeenCalled();
  });

  it('throws when the signer address does not match the funding source', async () => {
    const client = {
      prepareAccountTransaction: vi.fn().mockResolvedValue({ unsignedTxXdr: 'AAAA_UNSIGNED' }),
    };
    vi.mocked(signVarialTransaction).mockResolvedValue({
      signedTxXdr: 'AAAA_SIGNED',
      signerAddress: 'G' + 'B'.repeat(55),
      networkPassphrase: 'Test SDF Network ; September 2015',
    });

    await expect(tryVarialSenderSigning(client, PAYLOAD)).rejects.toBeInstanceOf(
      VarialSenderSigningError,
    );
  });

  it('throws when the user rejects Varial signing (no backend fallback)', async () => {
    const client = {
      prepareAccountTransaction: vi.fn().mockResolvedValue({ unsignedTxXdr: 'AAAA_UNSIGNED' }),
    };
    vi.mocked(signVarialTransaction).mockRejectedValue(new Error('User declined request'));

    await expect(tryVarialSenderSigning(client, PAYLOAD)).rejects.toMatchObject({
      code: 'USER_REJECTED',
    });
  });
});
