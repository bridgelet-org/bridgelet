import { BridgeletApiError, RateLimitError, getDefaultClient } from '@/lib/api/client';
import { publicEnv } from '@/lib/env';

export type PasskeyClaimErrorCode =
  | 'cancelled'
  | 'unsupported'
  | 'deployment_failed'
  | 'sponsorship_refused'
  | 'rate_limited'
  | 'rpc_unreachable';

export class PasskeyClaimError extends Error {
  readonly code: PasskeyClaimErrorCode;
  readonly retryAfter: number | null;

  constructor(code: PasskeyClaimErrorCode, message: string, retryAfter: number | null = null) {
    super(message);
    this.name = 'PasskeyClaimError';
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface PasskeyClaimConfig {
  rpcUrl: string;
  networkPassphrase: string;
  accountWasmHash: string;
  webauthnVerifierAddress: string;
  rpId?: string;
  rpName?: string;
}

const WASM_HASH_PATTERN = /^[0-9a-f]{64}$/i;
const CONTRACT_ADDRESS_PATTERN = /^C[A-Z2-7]{55}$/;

export function isSmartAccountAddress(address: string | undefined): address is string {
  return typeof address === 'string' && CONTRACT_ADDRESS_PATTERN.test(address);
}

function isHttpsUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export function getPasskeyClaimConfig(): PasskeyClaimConfig | null {
  const rpcUrl = publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL;
  const networkPassphrase = publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_NETWORK_PASSPHRASE;
  const accountWasmHash = publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH;
  const webauthnVerifierAddress =
    publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_WEBAUTHN_VERIFIER_ADDRESS;

  if (
    !isHttpsUrl(rpcUrl) ||
    !networkPassphrase ||
    !accountWasmHash ||
    !WASM_HASH_PATTERN.test(accountWasmHash) ||
    !isSmartAccountAddress(webauthnVerifierAddress)
  ) {
    return null;
  }

  return {
    rpcUrl,
    networkPassphrase,
    accountWasmHash,
    webauthnVerifierAddress,
    ...(publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_RP_ID
      ? { rpId: publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_RP_ID }
      : {}),
    ...(publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_RP_NAME
      ? { rpName: publicEnv.NEXT_PUBLIC_SMART_ACCOUNT_RP_NAME }
      : {}),
  };
}

export function isPasskeyClaimFlagEnabled(): boolean {
  return publicEnv.NEXT_PUBLIC_PASSKEY_CLAIM_ENABLED;
}

export async function isPasskeyClaimRuntimeAvailable(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (window.isSecureContext === false) return false;
  if (
    typeof window.PublicKeyCredential === 'undefined' ||
    typeof navigator.credentials?.create !== 'function' ||
    typeof navigator.credentials?.get !== 'function'
  ) {
    return false;
  }
  if (typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
    try {
      const available = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      if (!available) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function isPasskeyCancellation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return (
    candidate.name === 'NotAllowedError' ||
    candidate.name === 'AbortError' ||
    candidate.code === 4004
  );
}

function isNetworkFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; message?: unknown };
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  return (
    candidate.name === 'AbortError' ||
    candidate.name === 'TimeoutError' ||
    candidate.name === 'TypeError' ||
    /fetch failed|failed to fetch|networkerror|econnrefused|timed out|timeout/i.test(message)
  );
}

export function passkeyClaimErrorMessage(error: PasskeyClaimError): string {
  switch (error.code) {
    case 'cancelled':
      return 'Passkey prompt was cancelled. Try again, or use a wallet address instead.';
    case 'unsupported':
      return 'Passkeys are not available in this browser. Use a Stellar wallet address instead.';
    case 'sponsorship_refused':
      return 'The deployment sponsorship was refused. Try again, or use a wallet address instead.';
    case 'rate_limited':
      return error.retryAfter != null
        ? `Too many attempts. Please wait ${error.retryAfter} second${error.retryAfter !== 1 ? 's' : ''} before trying again.`
        : 'Too many attempts. Please wait a moment before trying again.';
    case 'rpc_unreachable':
      return 'Could not reach the Stellar network. Check your connection and try again.';
    case 'deployment_failed':
    default:
      return 'The smart account could not be created. Please try again.';
  }
}

export async function createPasskeySmartAccount(claimToken: string): Promise<{ address: string }> {
  const config = getPasskeyClaimConfig();
  if (!config) {
    throw new PasskeyClaimError(
      'unsupported',
      'Passkeys are not available in this browser. Use a Stellar wallet address instead.',
    );
  }

  let contractId: string;
  let relayerPayload: { func: string; auth: string[] } | undefined;
  try {
    const { SmartAccountKit, IndexedDBStorage } = await import('smart-account-kit');
    const kit = new SmartAccountKit({
      ...config,
      storage: new IndexedDBStorage(),
    });
    const result = await kit.createWallet('Bridgelet', 'Bridgelet recipient', {
      autoSubmit: false,
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
      },
    });
    contractId = result.contractId;
    relayerPayload = result.relayerPayload;
  } catch (error) {
    if (isPasskeyCancellation(error)) {
      throw new PasskeyClaimError(
        'cancelled',
        'Passkey prompt was cancelled. Try again, or use a wallet address instead.',
      );
    }
    if (isNetworkFailure(error)) {
      throw new PasskeyClaimError(
        'rpc_unreachable',
        'Could not reach the Stellar network. Check your connection and try again.',
      );
    }
    throw new PasskeyClaimError(
      'deployment_failed',
      'The smart account could not be created. Please try again.',
    );
  }

  if (!isSmartAccountAddress(contractId) || !relayerPayload?.func || !relayerPayload.auth?.length) {
    throw new PasskeyClaimError(
      'deployment_failed',
      'The smart account could not be created. Please try again.',
    );
  }

  try {
    await getDefaultClient().relaySmartAccountDeployment(claimToken, relayerPayload);
  } catch (error) {
    if (error instanceof RateLimitError) {
      throw new PasskeyClaimError(
        'rate_limited',
        error.retryAfter != null
          ? `Too many attempts. Please wait ${error.retryAfter} second${error.retryAfter !== 1 ? 's' : ''} before trying again.`
          : 'Too many attempts. Please wait a moment before trying again.',
        error.retryAfter,
      );
    }
    if (error instanceof BridgeletApiError) {
      if (error.statusCode === 429) {
        throw new PasskeyClaimError(
          'rate_limited',
          'Too many attempts. Please wait a moment before trying again.',
        );
      }
      if ([400, 401, 403, 404, 409].includes(error.statusCode)) {
        throw new PasskeyClaimError(
          'sponsorship_refused',
          'The deployment sponsorship was refused. Try again, or use a wallet address instead.',
        );
      }
      throw new PasskeyClaimError(
        'deployment_failed',
        'The smart account could not be created. Please try again.',
      );
    }
    if (isNetworkFailure(error)) {
      throw new PasskeyClaimError(
        'rpc_unreachable',
        'Could not reach the Stellar network. Check your connection and try again.',
      );
    }
    throw new PasskeyClaimError(
      'deployment_failed',
      'The smart account could not be created. Please try again.',
    );
  }

  return { address: contractId };
}
