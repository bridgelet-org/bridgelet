import {
  BridgeletApiError,
  type BridgeletClient,
  type PreparedAccountTransaction,
} from '@/lib/create-bridgelet-client';
import type { CreateAccountRequest } from '@/lib/bridgelet';
import {
  isVarialTransactionSigningAvailable,
  signVarialTransaction,
  type SignedVarialTransaction,
} from '@/lib/wallet';

export type VarialSigningMode = 'varial-client' | 'backend';

export type VarialSenderSigningResult =
  | {
      mode: 'varial-client';
      signed: SignedVarialTransaction;
      prepared: PreparedAccountTransaction;
    }
  | {
      mode: 'backend';
      reason: string;
    };

export class VarialSenderSigningError extends Error {
  readonly code: 'USER_REJECTED' | 'SIGNER_MISMATCH' | 'SIGNING_FAILED';

  constructor(code: VarialSenderSigningError['code'], message: string) {
    super(message);
    this.name = 'VarialSenderSigningError';
    this.code = code;
  }
}

/**
 * Feature flag for the Varial sender-signing experiment (default: disabled).
 *
 * The SDK does not implement `POST /accounts/prepare` yet, so when this is on
 * the send flow issues a request that is expected to 404 before falling back.
 * Leaving it off keeps the default send path free of that dead request; opt in
 * explicitly (truthy value) only when the SDK side exists.
 */
export function isVarialSenderSigningEnabled(): boolean {
  const raw = process.env['NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING'];
  if (raw == null || raw.trim() === '') return false;
  return ['1', 'true', 'on', 'yes'].includes(raw.trim().toLowerCase());
}

export function isPrepareUnavailableError(err: unknown): boolean {
  if (err instanceof BridgeletApiError && [404, 405, 422, 501].includes(err.statusCode)) {
    return true;
  }
  if (!(err instanceof Error)) return false;
  return (
    err.message.includes('Missing unsigned transaction XDR') ||
    err.message.includes('Varial transaction signing is not available')
  );
}

export function isUserRejectedSigningError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const message = err.message.toLowerCase();
  return (
    message.includes('user rejected') ||
    message.includes('user declined') ||
    message.includes('rejected by user') ||
    message.includes('denied by the user') ||
    message.includes('request was rejected')
  );
}

/**
 * Attempt experimental Varial client-side signing for account creation.
 * Returns backend mode (with reason) when prepare/signing is unavailable.
 * Throws VarialSenderSigningError when the user rejects or signer mismatches.
 */
export async function tryVarialSenderSigning(
  client: Pick<BridgeletClient, 'prepareAccountTransaction'>,
  payload: CreateAccountRequest,
): Promise<VarialSenderSigningResult> {
  if (!isVarialSenderSigningEnabled()) {
    return { mode: 'backend', reason: 'feature-flag-disabled' };
  }

  if (!isVarialTransactionSigningAvailable()) {
    return { mode: 'backend', reason: 'varial-signing-unavailable' };
  }

  let prepared: PreparedAccountTransaction;
  try {
    prepared = await client.prepareAccountTransaction(payload);
  } catch (err) {
    if (isPrepareUnavailableError(err)) {
      return { mode: 'backend', reason: 'prepare-unavailable' };
    }
    throw err;
  }

  if (!prepared.unsignedTxXdr?.trim()) {
    return { mode: 'backend', reason: 'missing-unsigned-xdr' };
  }

  let signed: SignedVarialTransaction;
  try {
    signed = await signVarialTransaction(prepared.unsignedTxXdr);
  } catch (err) {
    if (isUserRejectedSigningError(err)) {
      throw new VarialSenderSigningError(
        'USER_REJECTED',
        'Varial signing was cancelled. Confirm again when you are ready to approve the transaction.',
      );
    }
    if (isPrepareUnavailableError(err)) {
      return { mode: 'backend', reason: 'varial-signing-unavailable' };
    }
    throw new VarialSenderSigningError(
      'SIGNING_FAILED',
      err instanceof Error ? err.message : 'Varial signing failed.',
    );
  }

  if (signed.signerAddress !== payload.fundingSource) {
    throw new VarialSenderSigningError(
      'SIGNER_MISMATCH',
      'Connected Varial account does not match the funding wallet for this payment.',
    );
  }

  return { mode: 'varial-client', signed, prepared };
}

export function toCreateAccountRequestWithVarialSignature(
  payload: CreateAccountRequest,
  signed: SignedVarialTransaction,
): CreateAccountRequest {
  return {
    ...payload,
    signedTxXdr: signed.signedTxXdr,
    signerAddress: signed.signerAddress,
    networkPassphrase: signed.networkPassphrase,
    signingMode: 'varial-client',
  };
}
