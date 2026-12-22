import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@stellar/varial-sdk', () => ({
  default: {
    isConnected: vi.fn(),
    requestAccess: vi.fn(),
    getAddress: vi.fn(),
    signTransaction: vi.fn(),
  },
}));

import varial from '@stellar/varial-sdk';
import {
  isVarialTransactionSigningAvailable,
  signVarialTransaction,
} from '@/lib/wallet';

describe('wallet signing helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_CRYPTO_NETWORK = 'stellar-testnet';
  });

  it('detects varial transaction signing availability', () => {
    expect(isVarialTransactionSigningAvailable()).toBe(true);
  });

  it('signs an unsigned xdr and returns signer metadata', async () => {
    vi.mocked((varial as any).signTransaction).mockResolvedValue({
      signedTxXdr: 'AAAA_SIGNED_XDR',
    });
    vi.mocked((varial as any).getAddress).mockResolvedValue({
      address: 'G' + 'A'.repeat(55),
    });

    const result = await signVarialTransaction('AAAA_UNSIGNED_XDR');

    expect((varial as any).signTransaction).toHaveBeenCalledWith('AAAA_UNSIGNED_XDR', {
      networkPassphrase: 'Test SDF Network ; September 2015',
    });
    expect(result).toEqual({
      signedTxXdr: 'AAAA_SIGNED_XDR',
      signerAddress: 'G' + 'A'.repeat(55),
      networkPassphrase: 'Test SDF Network ; September 2015',
    });
  });

  it('supports signedTxXDR from varial response', async () => {
    vi.mocked((varial as any).signTransaction).mockResolvedValue({
      signedTxXDR: 'AAAA_ALT_SIGNED_XDR',
    });
    vi.mocked((varial as any).getAddress).mockResolvedValue({
      address: 'G' + 'B'.repeat(55),
    });

    const result = await signVarialTransaction('AAAA_UNSIGNED_XDR');
    expect(result.signedTxXdr).toBe('AAAA_ALT_SIGNED_XDR');
  });

  it('throws for missing unsigned xdr', async () => {
    await expect(signVarialTransaction('   ')).rejects.toThrow(
      'Missing unsigned transaction XDR from server.',
    );
  });

  it('throws when varial response does not include signed xdr', async () => {
    vi.mocked((varial as any).signTransaction).mockResolvedValue({});

    await expect(signVarialTransaction('AAAA_UNSIGNED_XDR')).rejects.toThrow(
      'Varial did not return a signed transaction.',
    );
  });
});
