import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ANALYTICS_EVENT_NAMES,
  buildBasePayload as buildSharedBasePayload,
  createAnalyticsDispatcher,
} from '@bridgelet/analytics';
import {
  analytics,
  appVersion,
  buildBasePayload,
  CLAIM_FAILED_ERROR_TYPES,
  conditional,
  createDeduplicationStore,
  daysRemainingUntil,
  DEDUP_MAX_ENTRIES,
  DEDUP_TTL_MS,
  DEDUPLICATED_EVENTS,
  detectDeviceType,
  ERROR_TYPES,
  ErrorType,
  getAnonymousId,
  getSessionId,
  isDoNotTrackEnabled,
  type ClaimFailedErrorType,
  type ExplorerJourney,
  type ExplorerSourceScreen,
  VALID_EXPIRY_WINDOWS,
  type ValidationError,
} from '@/lib/analytics';
import {
  resetAnalyticsConsent,
  setAnalyticsConsent,
} from '@/lib/analytics-consent';

function plausibleMock() {
  return vi.fn();
}

/**
 * Replaces the global navigator with a stub carrying the given Do Not Track
 * properties. A real `userAgent` is always supplied so `buildBasePayload()`
 * keeps degrading exactly as it does in a browser.
 */
function stubNavigatorWith(dntProperties: Record<string, unknown>): void {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
    ...dntProperties,
  });
}

describe('#983 Send Form Started', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('sends the spec event with the sender journey and first field', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: unknown }).plausible = plausible;

    analytics.sendFormStarted({ firstField: 'amount' });

    expect(plausible).toHaveBeenCalledWith(
      'Send Form Started',
      expect.objectContaining({
        props: expect.objectContaining({ journey: 'sender', first_field: 'amount' }),
      }),
    );
  });
});

describe('appVersion', () => {
  it('reads the build-time NEXT_PUBLIC_APP_VERSION when set', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_VERSION', '1.4.2');
    expect(appVersion()).toBe('1.4.2');
  });

  it('falls back to "unknown" without a configured version', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_VERSION', '');
    expect(appVersion()).toBe('unknown');
  });
});

describe('shared analytics package', () => {
  it('keeps the shared event names in sync with the specification', () => {
    const spec = readFileSync(resolve(process.cwd(), '../docs/analytics-spec.md'), 'utf8');
    const specEventNames = [...spec.matchAll(/^#### `([^`]+)`$/gm)].map(([, name]) => name);

    expect(ANALYTICS_EVENT_NAMES).toHaveLength(40);
    expect(ANALYTICS_EVENT_NAMES).toEqual(specEventNames);
  });

  it('builds a base payload for each platform and dispatches through a provider callback', () => {
    const payload = buildSharedBasePayload('ios', { app_version: '1.0.0', device_type: 'mobile' });
    const provider = vi.fn();
    const dispatch = createAnalyticsDispatcher(provider);

    dispatch('Claim Succeeded', payload);

    expect(payload).toEqual({
      app_version: '1.0.0',
      user_agent: '',
      device_type: 'mobile',
      referrer: null,
      platform: 'ios',
      analytics_spec_version: '1.1',
    });
    expect(provider).toHaveBeenCalledWith('Claim Succeeded', payload);
  });
});

describe('detectDeviceType', () => {
  it('classifies mobile user agents', () => {
    expect(detectDeviceType('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe('mobile');
    expect(detectDeviceType('Mozilla/5.0 (Linux; Android 14) Mobile')).toBe('mobile');
  });

  it('classifies tablet user agents', () => {
    expect(detectDeviceType('Mozilla/5.0 (iPad; CPU OS 17_0)')).toBe('tablet');
    expect(detectDeviceType('Mozilla/5.0 (Linux; Android 13) Tablet')).toBe('tablet');
  });

  it('classifies desktop user agents', () => {
    expect(detectDeviceType('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36')).toBe('desktop');
    expect(detectDeviceType('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('desktop');
  });

  it('defaults to desktop when the user agent is empty or absent', () => {
    expect(detectDeviceType('')).toBe('desktop');
    expect(detectDeviceType(undefined)).toBe('desktop');
  });
});

describe('buildBasePayload', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('carries the Â§3.1 base fields', () => {
    const payload = buildBasePayload();
    expect(payload).toEqual(
      expect.objectContaining({
        app_version: expect.any(String),
        user_agent: expect.any(String),
        device_type: expect.stringMatching(/^(mobile|tablet|desktop)$/),
        platform: 'web',
        journey: 'shared',
        network: 'testnet',
        timestamp: expect.any(String),
      }),
    );
    expect('referrer' in payload).toBe(true);
    expect(Number.isNaN(Date.parse(payload.timestamp as string))).toBe(false);
  });

  it('accepts an explicit journey from the emitting event', () => {
    expect(buildBasePayload('recipient').journey).toBe('recipient');
  });

  it('tags the payload as mainnet only for a mainnet/public network', () => {
    vi.stubEnv('NEXT_PUBLIC_CRYPTO_NETWORK', 'stellar-mainnet');
    expect(buildBasePayload().network).toBe('mainnet');

    vi.stubEnv('NEXT_PUBLIC_CRYPTO_NETWORK', 'stellar-testnet');
    expect(buildBasePayload().network).toBe('testnet');
  });

  it('degrades to empty strings and null when browser APIs are absent', () => {
    vi.stubGlobal('navigator', undefined);
    vi.stubGlobal('document', undefined);

    const payload = buildBasePayload();
    expect(payload.user_agent).toBe('');
    expect(payload.device_type).toBe('desktop');
    expect(payload.referrer).toBeNull();

    vi.unstubAllGlobals();
  });
});

describe('error taxonomy (Â§6)', () => {
  it('lists exactly the eight standard error_type values from the spec', () => {
    expect(Object.keys(ERROR_TYPES)).toEqual([
      'invalid_token',
      'expired_token',
      'already_claimed',
      'invalid_wallet_address',
      'transaction_failed',
      'network_unavailable',
      'wallet_connection_failed',
      'unknown',
    ]);
  });
});

describe('conditional payload property helpers (Â§3.2)', () => {
  it('builds the claim_id property', () => {
    expect(conditional.claimId('tok_abc')).toEqual({ claim_id: 'tok_abc' });
  });

  it('builds the asset_type property', () => {
    expect(conditional.assetType('XLM')).toEqual({ asset_type: 'XLM' });
    expect(conditional.assetType('USDC')).toEqual({ asset_type: 'USDC' });
  });

  it('builds the amount_usd_equiv property from a numeric value', () => {
    expect(conditional.amountUsdEquiv(25.5)).toEqual({ amount_usd_equiv: 25.5 });
    expect(conditional.amountUsdEquiv(0)).toEqual({ amount_usd_equiv: 0 });
  });

  it('builds the expiry_days property for each valid window', () => {
    expect(conditional.expiryDays(1)).toEqual({ expiry_days: 1 });
    expect(conditional.expiryDays(7)).toEqual({ expiry_days: 7 });
    expect(conditional.expiryDays(30)).toEqual({ expiry_days: 30 });
    expect(conditional.expiryDays(90)).toEqual({ expiry_days: 90 });
  });

  it('builds the expiry_days property as null for a non-expiring payment', () => {
    expect(conditional.expiryDays(null)).toEqual({ expiry_days: null });
  });

  it('exposes the enumerated expiry windows from the spec', () => {
    expect(VALID_EXPIRY_WINDOWS).toEqual([1, 7, 30, 90]);
  });

  it('builds the error_type property', () => {
    expect(conditional.errorType('expired_token')).toEqual({ error_type: 'expired_token' });
    expect(conditional.errorType('invalid_token')).toEqual({ error_type: 'invalid_token' });
  });

  it('builds the error_code property', () => {
    expect(conditional.errorCode('TOKEN_EXPIRED')).toEqual({ error_code: 'TOKEN_EXPIRED' });
    expect(conditional.errorCode('unknown')).toEqual({ error_code: 'unknown' });
  });
});

describe('conditional props wired into emitted events', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('Claim Verified carries claim_id and asset_type via the helpers', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimVerified({
      claimId: 'tok_abc',
      assetType: 'XLM',
      expiryDaysRemaining: 7,
      verificationTimeMs: 42,
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({ claim_id: 'tok_abc', asset_type: 'XLM' }),
    );
  });

  it('Claim Verified omits asset_type when no asset is available', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimVerified({ claimId: 'tok_abc', verificationTimeMs: 42 });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(expect.objectContaining({ claim_id: 'tok_abc' }));
    expect('asset_type' in call[1].props).toBe(false);
  });

  it('Claim CTA Clicked carries claim_id and asset_type via the helpers', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimCtaClicked({ claimId: 'tok_abc', assetType: 'XLM' });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({ journey: 'recipient', claim_id: 'tok_abc', asset_type: 'XLM' }),
    );
  });
});

describe('analytics.errorDisplayed', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('emits Error Displayed with error_type and error_code', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.errorDisplayed({
      journey: 'recipient',
      claimId: 'tok_123',
      errorType: 'expired_token',
      errorCode: 'TOKEN_EXPIRED',
      sourceScreen: 'claim_landing',
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[0]).toBe('Error Displayed');
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'recipient',
        claim_id: 'tok_123',
        error_type: 'expired_token',
        error_code: 'TOKEN_EXPIRED',
        source_screen: 'claim_landing',
      }),
    );
  });

  it('defaults error_code to "unknown" and omits claim_id when not provided', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.errorDisplayed({
      journey: 'sender',
      errorType: 'invalid_token',
      sourceScreen: 'claim_landing',
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'sender',
        error_type: 'invalid_token',
        error_code: 'unknown',
        source_screen: 'claim_landing',
      }),
    );
    expect('claim_id' in call[1].props).toBe(false);
  });
});

describe('track base payload merge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('attaches the base payload to every tracking call', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimPageViewed({ claimId: 'tok_123', entryChannel: 'direct' });
    analytics.claimInitiated({ claimId: 'tok_123' });
    analytics.claimSuccess({ claimId: 'tok_123' });
    analytics.claimError({
      claimId: 'tok_123',
      errorType: 'transaction_failed',
      attemptNumber: 1,
    });
    analytics.claimVerified({
      claimId: 'tok_123',
      verificationTimeMs: 42,
      expiryDaysRemaining: 7,
    });
    analytics.claimCtaClicked({ claimId: 'tok_123' });

    const plausible = (window as unknown as { plausible: ReturnType<typeof plausibleMock> })
      .plausible;
    expect(plausible).toHaveBeenCalledTimes(6);

    for (const call of plausible.mock.calls) {
      expect(call[1]).toEqual({
        props: expect.objectContaining({
          app_version: expect.any(String),
          user_agent: expect.any(String),
          device_type: expect.stringMatching(/^(mobile|tablet|desktop)$/),
          network: expect.stringMatching(/^(testnet|mainnet)$/),
        }),
      });
      expect('referrer' in call[1].props).toBe(true);
      expect(call[1].props.platform).toBe('web');
      expect(call[1].props.journey).toMatch(/^(sender|recipient|shared)$/);
      expect(call[1].props.timestamp).toEqual(expect.any(String));
      expect(call[1].props.session_id).toEqual(expect.any(String));
    }
  });

  it('sends the configured network on every tracked event', () => {
    vi.stubEnv('NEXT_PUBLIC_CRYPTO_NETWORK', 'stellar-mainnet');
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimPageViewed({ claimId: 'network-claim-1', entryChannel: 'direct' });
    analytics.claimSuccess({ claimId: 'network-claim-2' });

    const plausible = (window as unknown as { plausible: ReturnType<typeof plausibleMock> })
      .plausible;
    expect(plausible).toHaveBeenCalledTimes(2);
    for (const call of plausible.mock.calls) {
      expect(call[1].props.network).toBe('mainnet');
    }
  });

  it('merges event-specific props next to the base payload', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimVerified({
      claimId: 'tok_123',
      assetType: 'XLM',
      expiryDaysRemaining: 7,
      verificationTimeMs: 42,
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[0]).toBe('Claim Verified');
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'recipient',
        claim_id: 'tok_123',
        asset_type: 'XLM',
        expiry_days_remaining: 7,
        verification_time_ms: 42,
      }),
    );
  });

  it('lets event props override the base payload', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimError({
      claimId: 'tok_123',
      errorType: 'network_error',
      attemptNumber: 1,
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({
        app_version: expect.any(String),
        user_agent: expect.any(String),
        device_type: expect.stringMatching(/^(mobile|tablet|desktop)$/),
        error_type: 'network_error',
      }),
    );
    expect(typeof call[1].props.referrer === 'string' || call[1].props.referrer === null).toBe(
      true,
    );
  });

  it('no-ops when the window object is unavailable', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;
    vi.stubGlobal('window', undefined);

    expect(() => analytics.claimPageViewed({ claimId: 'tok_123', entryChannel: 'direct' })).not.toThrow();
    expect(plausible).not.toHaveBeenCalled();
  });
});

describe('analytics.errorDisplayed (cluster-owned error types)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const clusterTypes: ErrorType[] = [
    'already_claimed',
    'invalid_wallet_address',
    'transaction_failed',
    'network_unavailable',
  ];

  it.each(clusterTypes)('emits Error Displayed with error_type %s', (errorType) => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.errorDisplayed({
      journey: 'recipient',
      claimId: 'tok_123',
      errorType,
      errorCode: 'TEST_CODE',
      sourceScreen: 'claim_landing',
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[0]).toBe('Error Displayed');
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'recipient',
        claim_id: 'tok_123',
        error_type: errorType,
        error_code: 'TEST_CODE',
        source_screen: 'claim_landing',
      }),
    );
  });

  it('defaults error_code to "unknown" when no machine-readable code is available', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.errorDisplayed({
      journey: 'recipient',
      errorType: 'network_unavailable',
      sourceScreen: 'claim_landing',
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'recipient',
        error_type: 'network_unavailable',
        error_code: 'unknown',
        source_screen: 'claim_landing',
      }),
    );
  });
});

describe('analytics.errorDisplayed (wallet connection & catch-all)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('emits Error Displayed with wallet_connection_failed on the sender journey', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.errorDisplayed({
      journey: 'sender',
      errorType: 'wallet_connection_failed',
      errorCode: 'CONNECTION_DENIED',
      sourceScreen: 'send_form_connect',
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'sender',
        error_type: 'wallet_connection_failed',
        error_code: 'CONNECTION_DENIED',
        source_screen: 'send_form_connect',
      }),
    );
  });

  it('emits Error Displayed with the catch-all unknown type on the recipient journey', () => {
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.errorDisplayed({
      journey: 'recipient',
      claimId: 'tok_abc',
      errorType: 'unknown',
      errorCode: 'CLAIM_LOAD_FAILED',
      sourceScreen: 'claim_landing',
    });

    const call = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]!;
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'recipient',
        claim_id: 'tok_abc',
        error_type: 'unknown',
        error_code: 'CLAIM_LOAD_FAILED',
        source_screen: 'claim_landing',
      }),
    );
  });
});

describe('ValidationError type taxonomy', () => {
  it('accepts all three Â§5.2 validation_error values at compile time', () => {
    const values: ValidationError[] = ['invalid_prefix', 'invalid_length', 'invalid_checksum'];
    expect(values).toHaveLength(3);
  });
});

describe('daysRemainingUntil', () => {
  it('returns approximately 1 for a timestamp 24 h in the future', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(daysRemainingUntil(future)).toBe(1);
  });

  it('returns 0 for a timestamp in the past', () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(daysRemainingUntil(past)).toBe(0);
  });

  it('returns undefined for an invalid ISO string', () => {
    expect(daysRemainingUntil('not-a-date')).toBeUndefined();
  });
});

describe('recipient claim pipeline events (Â§5.2â€“Â§5.3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const latest = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible.mock
      .calls[0]!;

  describe('analytics.walletAddressValidationFailed (Â§5.2)', () => {
    it('emits Wallet Address Validation Failed with required fields', () => {
      mockPlausible();
      analytics.walletAddressValidationFailed({
        claimId: 'claim-abc',
        validationError: 'invalid_prefix',
        attemptNumber: 1,
      });

      const call = latest();
      expect(call[0]).toBe('Wallet Address Validation Failed');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-abc',
          validation_error: 'invalid_prefix',
          attempt_number: 1,
        }),
      );
    });

    it('omits claim_id when not provided', () => {
      mockPlausible();
      analytics.walletAddressValidationFailed({
        validationError: 'invalid_length',
        attemptNumber: 2,
      });

      const props = latest()[1].props as {
        claim_id?: string;
        validation_error: string;
        attempt_number: number;
      };
      expect(props).not.toHaveProperty('claim_id');
      expect(props.validation_error).toBe('invalid_length');
      expect(props.attempt_number).toBe(2);
    });

    it('passes invalid_checksum variant', () => {
      mockPlausible();
      analytics.walletAddressValidationFailed({
        claimId: 'claim-xyz',
        validationError: 'invalid_checksum',
        attemptNumber: 3,
      });

      const props = latest()[1].props as { validation_error: string };
      expect(props.validation_error).toBe('invalid_checksum');
    });

    it('increments attempt_number on successive failures', () => {
      mockPlausible();
      for (let i = 1; i <= 3; i++) {
        analytics.walletAddressValidationFailed({
          claimId: 'claim-seq',
          validationError: 'invalid_prefix',
          attemptNumber: i,
        });
      }
      const attempts = (
        window as unknown as { plausible: ReturnType<typeof plausibleMock> }
      ).plausible.mock.calls.map((c) => c[1].props.attempt_number);
      expect(attempts).toEqual([1, 2, 3]);
    });
  });

  describe('analytics.claimConfirmationViewed (Â§5.3)', () => {
    it('emits Claim Confirmation Viewed with claim_id and asset_type', () => {
      mockPlausible();
      analytics.claimConfirmationViewed({ claimId: 'claim-def', assetType: 'XLM' });

      const call = latest();
      expect(call[0]).toBe('Claim Confirmation Viewed');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-def',
          asset_type: 'XLM',
        }),
      );
    });

    it('omits asset_type when not provided', () => {
      mockPlausible();
      analytics.claimConfirmationViewed({ claimId: 'claim-def' });

      const props = latest()[1].props as { asset_type?: string };
      expect(props).not.toHaveProperty('asset_type');
    });
  });

  describe('analytics.claimSubmitted (Â§5.3)', () => {
    it('emits Claim Submitted with claim_id and asset_type', () => {
      mockPlausible();
      analytics.claimSubmitted({ claimId: 'claim-ghi', assetType: 'USDC' });

      const call = latest();
      expect(call[0]).toBe('Claim Submitted');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-ghi',
          asset_type: 'USDC',
        }),
      );
    });

    it('omits asset_type when not provided', () => {
      mockPlausible();
      analytics.claimSubmitted({ claimId: 'claim-ghi' });

      const props = latest()[1].props as { asset_type?: string };
      expect(props).not.toHaveProperty('asset_type');
    });
  });

  describe('analytics.claimSucceeded (Â§5.3)', () => {
    it('emits Claim Succeeded with all optional fields present', () => {
      mockPlausible();
      analytics.claimSucceeded({
        claimId: 'claim-jkl',
        assetType: 'XLM',
        timeToClaimHours: 3,
        sweepDurationMs: 4200,
        entryChannel: 'whatsapp',
      });

      const call = latest();
      expect(call[0]).toBe('Claim Succeeded');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-jkl',
          asset_type: 'XLM',
          time_to_claim_hours: 3,
          sweep_duration_ms: 4200,
          entry_channel: 'whatsapp',
        }),
      );
    });

    it('defaults entry_channel to "unknown" when omitted', () => {
      mockPlausible();
      analytics.claimSucceeded({ claimId: 'claim-mno' });

      const props = latest()[1].props as { entry_channel: string };
      expect(props.entry_channel).toBe('unknown');
    });

    it('omits time_to_claim_hours and sweep_duration_ms when undefined', () => {
      mockPlausible();
      analytics.claimSucceeded({ claimId: 'claim-pqr' });

      const props = latest()[1].props as {
        time_to_claim_hours?: number;
        sweep_duration_ms?: number;
      };
      expect(props).not.toHaveProperty('time_to_claim_hours');
      expect(props).not.toHaveProperty('sweep_duration_ms');
    });

    it('omits asset_type when not provided', () => {
      mockPlausible();
      analytics.claimSucceeded({ claimId: 'claim-stu' });

      const props = latest()[1].props as { asset_type?: string };
      expect(props).not.toHaveProperty('asset_type');
    });
  });

  it('no-ops when the window object is unavailable', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;
    vi.stubGlobal('window', undefined);

    expect(() =>
      analytics.walletAddressValidationFailed({
        claimId: 'ssr-test',
        validationError: 'invalid_prefix',
        attemptNumber: 1,
      }),
    ).not.toThrow();
    expect(plausible).not.toHaveBeenCalled();
  });
});

describe('ClaimFailedErrorType taxonomy', () => {
  it('exposes the five §5.3 values', () => {
    const keys = Object.keys(CLAIM_FAILED_ERROR_TYPES);
    expect(keys).toContain('network_error');
    expect(keys).toContain('token_expired');
    expect(keys).toContain('already_claimed');
    expect(keys).toContain('transaction_failed');
    expect(keys).toContain('unknown');
  });

  it('each key maps to itself (const enum pattern)', () => {
    for (const [k, v] of Object.entries(CLAIM_FAILED_ERROR_TYPES)) {
      expect(k).toBe(v);
    }
  });
});

describe('post-claim events (§5.3–§5.4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const latest = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible.mock
      .calls[0]!;

  describe('analytics.claimFailed (§5.3)', () => {
    it('emits Claim Failed with all required fields', () => {
      mockPlausible();
      analytics.claimFailed({
        claimId: 'claim-001',
        assetType: 'XLM',
        errorCode: 'SUBMISSION_FAILED_FINAL',
        errorType: 'transaction_failed',
        attemptNumber: 1,
      });

      const call = latest();
      expect(call[0]).toBe('Claim Failed');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-001',
          asset_type: 'XLM',
          error_code: 'SUBMISSION_FAILED_FINAL',
          error_type: 'transaction_failed',
          attempt_number: 1,
        }),
      );
    });

    it('defaults error_code to "unknown" when omitted', () => {
      mockPlausible();
      analytics.claimFailed({
        claimId: 'claim-002',
        errorType: 'network_error',
        attemptNumber: 1,
      });

      const props = latest()[1].props as { error_code: string };
      expect(props.error_code).toBe('unknown');
    });

    it('omits asset_type when not provided', () => {
      mockPlausible();
      analytics.claimFailed({
        claimId: 'claim-003',
        errorType: 'unknown',
        attemptNumber: 1,
      });

      const props = latest()[1].props as { asset_type?: string };
      expect(props).not.toHaveProperty('asset_type');
    });

    it.each([
      'network_error',
      'token_expired',
      'already_claimed',
      'transaction_failed',
      'unknown',
    ] as ClaimFailedErrorType[])('emits correct error_type for %s', (errorType) => {
      mockPlausible();
      analytics.claimFailed({ claimId: 'claim-004', errorType, attemptNumber: 1 });

      const props = latest()[1].props as { error_type: ClaimFailedErrorType };
      expect(props.error_type).toBe(errorType);
    });

    it('increments attempt_number across successive failures', () => {
      mockPlausible();
      for (let i = 1; i <= 3; i++) {
        analytics.claimFailed({
          claimId: 'claim-seq',
          errorType: 'network_error',
          attemptNumber: i,
        });
      }
      const attempts = (
        window as unknown as { plausible: ReturnType<typeof plausibleMock> }
      ).plausible.mock.calls.map((c) => c[1].props.attempt_number);
      expect(attempts).toEqual([1, 2, 3]);
    });
  });

  describe('analytics.claimSuccessViewed (§5.4)', () => {
    it('emits Claim Success Viewed with claim_id and asset_type', () => {
      mockPlausible();
      analytics.claimSuccessViewed({ claimId: 'claim-005', assetType: 'USDC' });

      const call = latest();
      expect(call[0]).toBe('Claim Success Viewed');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-005',
          asset_type: 'USDC',
        }),
      );
    });

    it('omits asset_type when not provided', () => {
      mockPlausible();
      analytics.claimSuccessViewed({ claimId: 'claim-006' });

      const props = latest()[1].props as { asset_type?: string };
      expect(props).not.toHaveProperty('asset_type');
    });
  });

  describe('analytics.senderSignupCtaClicked (§5.4)', () => {
    it('emits Sender Signup CTA Clicked with fixed source value', () => {
      mockPlausible();
      analytics.senderSignupCtaClicked({ claimId: 'claim-007' });

      const call = latest();
      expect(call[0]).toBe('Sender Signup CTA Clicked');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-007',
          source: 'claim_success_screen',
        }),
      );
    });
  });

  describe('analytics.explorerLinkClicked (§5.4/§6)', () => {
    it('emits Explorer Link Clicked with recipient journey and claim_success source', () => {
      mockPlausible();
      analytics.explorerLinkClicked({
        journey: 'recipient',
        claimId: 'claim-008',
        sourceScreen: 'claim_success',
      });

      const call = latest();
      expect(call[0]).toBe('Explorer Link Clicked');
      expect(call[1].props).toEqual(
        expect.objectContaining({
          journey: 'recipient',
          claim_id: 'claim-008',
          source_screen: 'claim_success',
        }),
      );
    });

    it('emits Explorer Link Clicked with sender journey and payment_details source', () => {
      mockPlausible();
      analytics.explorerLinkClicked({
        journey: 'sender',
        claimId: 'claim-009',
        sourceScreen: 'payment_details',
      });

      const props = latest()[1].props as {
        journey: ExplorerJourney;
        source_screen: ExplorerSourceScreen;
      };
      expect(props.journey).toBe('sender');
      expect(props.source_screen).toBe('payment_details');
    });

    it.each([
      ['recipient', 'claim_success'],
      ['sender', 'payment_details'],
    ] as [ExplorerJourney, ExplorerSourceScreen][])(
      'accepts journey=%s, sourceScreen=%s',
      (journey, sourceScreen) => {
        mockPlausible();
        analytics.explorerLinkClicked({ journey, claimId: 'claim-010', sourceScreen });

        const props = latest()[1].props as {
          journey: ExplorerJourney;
          source_screen: ExplorerSourceScreen;
        };
        expect(props.journey).toBe(journey);
        expect(props.source_screen).toBe(sourceScreen);
      },
    );
  });

  it('no-ops when the window object is unavailable', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;
    vi.stubGlobal('window', undefined);

    expect(() =>
      analytics.claimFailed({
        claimId: 'ssr-test',
        errorType: 'unknown',
        attemptNumber: 1,
      }),
    ).not.toThrow();
    expect(plausible).not.toHaveBeenCalled();
  });
});

describe('getAnonymousId (§3.1)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setAnalyticsConsent('granted');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('generates a UUID v4 on first call', () => {
    const id = getAnonymousId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('persists the same id across multiple calls within the same session', () => {
    const first = getAnonymousId();
    const second = getAnonymousId();
    expect(first).toBe(second);
  });

  it('restores the id from localStorage on re-load', () => {
    const id = getAnonymousId();
    const restored = getAnonymousId();
    expect(restored).toBe(id);
  });

  it('stores the id in localStorage under the expected key', () => {
    getAnonymousId();
    expect(localStorage.getItem('bridgelet_anonymous_id')).not.toBeNull();
  });

  it('replaces an invalid stored value with a UUID v4', () => {
    localStorage.setItem('bridgelet_anonymous_id', 'not-a-uuid');

    const id = getAnonymousId();

    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(localStorage.getItem('bridgelet_anonymous_id')).toBe(id);
  });

  it('does not read or mint an id before consent or when DNT is enabled', () => {
    setAnalyticsConsent('denied');
    expect(getAnonymousId()).toBe('');
    expect(localStorage.getItem('bridgelet_anonymous_id')).toBeNull();

    setAnalyticsConsent('granted');
    stubNavigatorWith({ doNotTrack: '1' });
    expect(getAnonymousId()).toBe('');
    expect(localStorage.getItem('bridgelet_anonymous_id')).toBeNull();
  });
});

describe('getSessionId (§3.1)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setAnalyticsConsent('granted');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates a UUID v4 on first call', () => {
    const id = getSessionId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('returns the same id within the same session', () => {
    const first = getSessionId();
    const second = getSessionId();
    expect(first).toBe(second);
  });

  it('produces a different id after sessionStorage is cleared (new session)', () => {
    const first = getSessionId();
    sessionStorage.clear();
    const second = getSessionId();
    expect(first).not.toBe(second);
  });

  it('rotates the session id after 30 minutes without analytics activity', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_760_000_000_000);
    const first = getSessionId();

    now.mockReturnValue(1_760_000_000_000 + 30 * 60 * 1000);
    const next = getSessionId();

    expect(next).not.toBe(first);
    expect(sessionStorage.getItem('bridgelet_session_id')).toBe(next);
  });

  it('stores the id in sessionStorage under the expected key', () => {
    getSessionId();
    expect(sessionStorage.getItem('bridgelet_session_id')).not.toBeNull();
  });
});

describe('track() base-payload identity merge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const latest = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible.mock
      .calls[0]!;

  it('attaches anonymous_id and session_id to every emitted event', () => {
    mockPlausible();
    const anonId = getAnonymousId();
    const sessId = getSessionId();

    analytics.claimVerified({ claimId: 'claim-base', verificationTimeMs: 100 });

    const props = latest()[1].props as { anonymous_id: string; session_id: string };
    expect(props.anonymous_id).toBe(anonId);
    expect(props.session_id).toBe(sessId);
  });

  it('attaches identity fields to Claim CTA Clicked as well', () => {
    mockPlausible();
    analytics.claimCtaClicked({ claimId: 'claim-cta' });

    const props = latest()[1].props as { anonymous_id?: string; session_id?: string };
    expect(props).toHaveProperty('anonymous_id');
    expect(props).toHaveProperty('session_id');
  });

  it('tracks a sender viewing a recovered claim link with its location', () => {
    mockPlausible();
    analytics.claimLinkRecoveryViewed({ claimId: 'claim-recovery' });

    expect(latest()[0]).toBe('Claim Link Recovery Viewed');
    expect(latest()[1].props).toMatchObject({
      journey: 'sender',
      claim_id: 'claim-recovery',
      recovery_location: 'send_history',
    });
  });

  it('event-specific props override base fields when keys collide', () => {
    mockPlausible();
    analytics.errorDisplayed({
      journey: 'recipient',
      errorType: 'unknown',
      sourceScreen: 'claim_page',
    });

    const props = latest()[1].props as { anonymous_id?: string; session_id?: string };
    expect(props).toHaveProperty('anonymous_id');
    expect(props).toHaveProperty('session_id');
  });
});

describe('analytics.errorDisplayed shared journey & taxonomy (§6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const latest = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible.mock
      .calls[0]!;

  it('emits Error Displayed with all required fields', () => {
    mockPlausible();
    analytics.errorDisplayed({
      journey: 'recipient',
      claimId: 'claim-err-001',
      errorType: 'network_unavailable',
      errorCode: 'API_UNREACHABLE',
      sourceScreen: 'claim_page',
    });

    const props = latest()[1].props as {
      journey: string;
      claim_id: string;
      error_type: string;
      error_code: string;
      source_screen: string;
    };
    expect(props.journey).toBe('recipient');
    expect(props.claim_id).toBe('claim-err-001');
    expect(props.error_type).toBe('network_unavailable');
    expect(props.error_code).toBe('API_UNREACHABLE');
    expect(props.source_screen).toBe('claim_page');
  });

  it('defaults error_code to "unknown" when omitted', () => {
    mockPlausible();
    analytics.errorDisplayed({
      journey: 'recipient',
      errorType: 'unknown',
      sourceScreen: 'claim_page',
    });

    const props = latest()[1].props as { error_code: string };
    expect(props.error_code).toBe('unknown');
  });

  it('omits claim_id when null', () => {
    mockPlausible();
    analytics.errorDisplayed({
      journey: 'recipient',
      claimId: null,
      errorType: 'unknown',
      sourceScreen: 'claim_page',
    });

    const props = latest()[1].props as { claim_id?: string };
    expect(props).not.toHaveProperty('claim_id');
  });

  it.each(Object.keys(ERROR_TYPES) as ErrorType[])(
    'accepts error_type=%s from the taxonomy',
    (errorType) => {
      mockPlausible();
      analytics.errorDisplayed({ journey: 'shared', errorType, sourceScreen: 'test' });

      const props = latest()[1].props as { error_type: ErrorType };
      expect(props.error_type).toBe(errorType);
    },
  );

  it('accepts sender journey', () => {
    mockPlausible();
    analytics.errorDisplayed({
      journey: 'sender',
      errorType: 'wallet_connection_failed',
      sourceScreen: 'send_form',
    });

    const props = latest()[1].props as { journey: string };
    expect(props.journey).toBe('sender');
  });
});

describe('analytics.retryClicked (§6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const latest = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible.mock
      .calls[0]!;

  it('emits Retry Clicked with all required fields', () => {
    mockPlausible();
    analytics.retryClicked({
      journey: 'recipient',
      claimId: 'claim-retry-001',
      errorType: 'network_unavailable',
      attemptNumber: 2,
    });

    const call = latest();
    expect(call[0]).toBe('Retry Clicked');
    expect(call[1].props).toEqual(
      expect.objectContaining({
        journey: 'recipient',
        claim_id: 'claim-retry-001',
        error_type: 'network_unavailable',
        attempt_number: 2,
      }),
    );
  });

  it('omits claim_id when null', () => {
    mockPlausible();
    analytics.retryClicked({
      journey: 'recipient',
      claimId: null,
      errorType: 'unknown',
      attemptNumber: 1,
    });

    const props = latest()[1].props as { claim_id?: string };
    expect(props).not.toHaveProperty('claim_id');
  });

  it('increments attempt_number correctly across multiple retries', () => {
    mockPlausible();
    for (let i = 1; i <= 3; i++) {
      analytics.retryClicked({
        journey: 'recipient',
        claimId: 'claim-seq',
        errorType: 'network_unavailable',
        attemptNumber: i,
      });
    }
    const attempts = (
      window as unknown as { plausible: ReturnType<typeof plausibleMock> }
    ).plausible.mock.calls.map((c) => c[1].props.attempt_number);
    expect(attempts).toEqual([1, 2, 3]);
  });
});

describe('isDoNotTrackEnabled (§9.5)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { doNotTrack?: unknown }).doNotTrack;
  });

  it('returns true for the canonical navigator.doNotTrack = "1"', () => {
    stubNavigatorWith({ doNotTrack: '1' });
    expect(isDoNotTrackEnabled()).toBe(true);
  });

  it('returns true for a numeric navigator.doNotTrack = 1', () => {
    stubNavigatorWith({ doNotTrack: 1 });
    expect(isDoNotTrackEnabled()).toBe(true);
  });

  it('tolerates surrounding whitespace on the signal value', () => {
    stubNavigatorWith({ doNotTrack: ' 1 ' });
    expect(isDoNotTrackEnabled()).toBe(true);
  });

  it('returns true for the legacy IE navigator.msDoNotTrack = "1"', () => {
    stubNavigatorWith({ msDoNotTrack: '1' });
    expect(isDoNotTrackEnabled()).toBe(true);
  });

  it('returns true for a window-level doNotTrack = "1" set by an extension', () => {
    stubNavigatorWith({});
    (window as unknown as { doNotTrack?: unknown }).doNotTrack = '1';
    expect(isDoNotTrackEnabled()).toBe(true);
  });

  it.each([
    ['the string "0"', '0'],
    ['the number 0', 0],
    ['the string "unspecified"', 'unspecified'],
    ['the string "yes"', 'yes'],
    ['an empty string', ''],
    ['null', null],
    ['undefined', undefined],
    ['a boolean', true],
    ['an object', {}],
  ] as [string, unknown][])(
    'returns false for a value that is not an opt-in (%s)',
    (_label, value) => {
      stubNavigatorWith({ doNotTrack: value });
      expect(isDoNotTrackEnabled()).toBe(false);
    },
  );

  it('returns false when the navigator exposes no DNT property at all', () => {
    stubNavigatorWith({});
    expect(isDoNotTrackEnabled()).toBe(false);
  });

  it('returns false when the navigator object is missing entirely', () => {
    vi.stubGlobal('navigator', undefined);
    expect(isDoNotTrackEnabled()).toBe(false);
  });

  it('returns false instead of throwing when the property access is hostile', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      get doNotTrack(): string {
        throw new Error('blocked by a privacy extension');
      },
    });
    expect(() => isDoNotTrackEnabled()).not.toThrow();
    expect(isDoNotTrackEnabled()).toBe(false);
  });

  it('is SSR-safe: returns false when there is no window', () => {
    vi.stubGlobal('window', undefined);
    expect(() => isDoNotTrackEnabled()).not.toThrow();
    expect(isDoNotTrackEnabled()).toBe(false);
  });
});

describe('track() honours prior consent (#1092)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAnalyticsConsent();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('suppresses events and mints no identifiers while no decision is recorded', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.claimVerified({ claimId: 'consent-001', verificationTimeMs: 12 });
    analytics.pageViewed({ page: 'home' });

    expect(plausible).not.toHaveBeenCalled();
    expect(localStorage.getItem('bridgelet_anonymous_id')).toBeNull();
    expect(sessionStorage.getItem('bridgelet_session_id')).toBeNull();
  });

  it('suppresses events after an explicit rejection', () => {
    setAnalyticsConsent('denied');
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.claimSubmitted({ claimId: 'consent-002' });

    expect(plausible).not.toHaveBeenCalled();
  });

  it('purges identifiers that existed before consent was revoked', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;
    setAnalyticsConsent('granted');
    analytics.sendFormViewed();
    expect(localStorage.getItem('bridgelet_anonymous_id')).not.toBeNull();

    setAnalyticsConsent('denied');
    analytics.sendFormViewed();

    expect(plausible).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bridgelet_anonymous_id')).toBeNull();
    expect(sessionStorage.getItem('bridgelet_session_id')).toBeNull();
    expect(sessionStorage.getItem('bridgelet_session_last_activity')).toBeNull();
  });

  it('delivers events after an explicit grant, without needing a reload', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.sendFormViewed();
    expect(plausible).not.toHaveBeenCalled();

    setAnalyticsConsent('granted');
    analytics.sendFormViewed();

    expect(plausible).toHaveBeenCalledTimes(1);
    expect(plausible.mock.calls[0]![0]).toBe('Send Form Viewed');
    expect(localStorage.getItem('bridgelet_anonymous_id')).not.toBeNull();
  });

  it('queues an event using Plausible documented q pattern before the script loads', () => {
    setAnalyticsConsent('granted');

    analytics.sendFormViewed();

    expect(window.plausible?.__bridgeletQueue).toBe(true);
    expect(window.plausible?.q).toHaveLength(1);
    expect(window.plausible?.q?.[0]?.[0]).toBe('Send Form Viewed');
    expect(window.plausible?.q?.[0]?.[1]).toEqual(
      expect.objectContaining({
        props: expect.objectContaining({ journey: 'sender' }),
      }),
    );
  });
});

describe('track() honours Do Not Track (§9.5)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    // #1092: DNT is an additional gate; consent is granted so this suite keeps
    // testing DNT rather than the consent default.
    setAnalyticsConsent('granted');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('suppresses the event entirely when the browser opts out', () => {
    stubNavigatorWith({ doNotTrack: '1' });
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.claimVerified({ claimId: 'dnt-001', verificationTimeMs: 12 });
    analytics.claimSubmitted({ claimId: 'dnt-001', assetType: 'XLM' });
    analytics.claimSucceeded({ claimId: 'dnt-001' });
    analytics.paymentCreated({ claimId: 'dnt-001', confirmationTimeMs: 30 });

    expect(plausible).not.toHaveBeenCalled();
  });

  it('delivers the event when the browser reports DNT: 0', () => {
    stubNavigatorWith({ doNotTrack: '0' });
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.claimVerified({ claimId: 'dnt-002', verificationTimeMs: 12 });

    expect(plausible).toHaveBeenCalledTimes(1);
    expect(plausible.mock.calls[0]![0]).toBe('Claim Verified');
  });

  it('delivers the event when the browser expresses no DNT preference', () => {
    stubNavigatorWith({ doNotTrack: null });
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.claimSubmitted({ claimId: 'dnt-003' });

    expect(plausible).toHaveBeenCalledTimes(1);
  });

  it('mints and persists no identifier for an opted-out visitor', () => {
    stubNavigatorWith({ doNotTrack: '1' });
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.claimVerified({ claimId: 'dnt-004', verificationTimeMs: 12 });

    expect(plausible).not.toHaveBeenCalled();
    // The gate must run before getAnonymousId()/getSessionId(), which write to
    // localStorage/sessionStorage as a side effect of being called.
    expect(localStorage.getItem('bridgelet_anonymous_id')).toBeNull();
    expect(sessionStorage.getItem('bridgelet_session_id')).toBeNull();
  });

  it('still mints identifiers when tracking is allowed', () => {
    stubNavigatorWith({ doNotTrack: '0' });
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock();

    analytics.claimVerified({ claimId: 'dnt-005', verificationTimeMs: 12 });

    expect(localStorage.getItem('bridgelet_anonymous_id')).not.toBeNull();
    expect(sessionStorage.getItem('bridgelet_session_id')).not.toBeNull();
  });
});

describe('message_id payload field (§9.4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const messageIds = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible.mock.calls.map(
      (c) => c[1].props.message_id as string,
    );

  it('attaches a UUID v4 message_id to every emitted event', () => {
    mockPlausible();
    analytics.sendFormViewed();
    analytics.claimSubmitted({ claimId: 'msg-001' });

    for (const id of messageIds()) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    }
  });

  it('mints a fresh message_id per event', () => {
    mockPlausible();
    analytics.sendFormViewed();
    analytics.sendFormViewed();

    const [first, second] = messageIds();
    expect(first).not.toBe(second);
  });

  it('does not reuse the anonymous_id or session_id as the message_id', () => {
    mockPlausible();
    analytics.claimSubmitted({ claimId: 'msg-002' });

    const props = (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible
      .mock.calls[0]![1].props as {
      message_id: string;
      anonymous_id: string;
      session_id: string;
    };
    expect(props.message_id).not.toBe(props.anonymous_id);
    expect(props.message_id).not.toBe(props.session_id);
  });
});

describe('event deduplication (§9.4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  const mockPlausible = () =>
    ((window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausibleMock());

  const dispatched = () =>
    (window as unknown as { plausible: ReturnType<typeof plausibleMock> }).plausible;

  it('deduplicates exactly the two events the spec names', () => {
    expect(DEDUPLICATED_EVENTS).toEqual(['Payment Created', 'Claim Succeeded']);
  });

  it('suppresses a repeated Payment Created for the same claim_id', () => {
    mockPlausible();
    analytics.paymentCreated({ claimId: 'dedup-pc-1', confirmationTimeMs: 40 });
    analytics.paymentCreated({ claimId: 'dedup-pc-1', confirmationTimeMs: 40 });

    expect(dispatched()).toHaveBeenCalledTimes(1);
  });

  it('suppresses a repeated Claim Succeeded for the same claim_id', () => {
    mockPlausible();
    analytics.claimSucceeded({ claimId: 'dedup-cs-1', sweepDurationMs: 900 });
    analytics.claimSucceeded({ claimId: 'dedup-cs-1', sweepDurationMs: 900 });

    expect(dispatched()).toHaveBeenCalledTimes(1);
  });

  it('delivers both Payment Created events for distinct claim_ids', () => {
    mockPlausible();
    analytics.paymentCreated({ claimId: 'dedup-pc-a', confirmationTimeMs: 40 });
    analytics.paymentCreated({ claimId: 'dedup-pc-b', confirmationTimeMs: 40 });

    const calls = dispatched().mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c[1].props.claim_id)).toEqual(['dedup-pc-a', 'dedup-pc-b']);
  });

  it('delivers both Claim Succeeded events for distinct claim_ids', () => {
    mockPlausible();
    analytics.claimSucceeded({ claimId: 'dedup-cs-a' });
    analytics.claimSucceeded({ claimId: 'dedup-cs-b' });

    expect(dispatched()).toHaveBeenCalledTimes(2);
  });

  it('does not collapse Payment Created and Claim Succeeded for the same claim_id', () => {
    mockPlausible();
    analytics.paymentCreated({ claimId: 'dedup-both-1', confirmationTimeMs: 40 });
    analytics.claimSucceeded({ claimId: 'dedup-both-1' });

    const calls = dispatched().mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c[0])).toEqual(['Payment Created', 'Claim Succeeded']);
  });

  it('leaves events outside §9.4 un-deduplicated', () => {
    mockPlausible();
    analytics.claimSubmitted({ claimId: 'dedup-other-1' });
    analytics.claimSubmitted({ claimId: 'dedup-other-1' });
    analytics.claimFailed({
      claimId: 'dedup-other-1',
      errorType: 'network_error',
      attemptNumber: 1,
    });
    analytics.claimFailed({
      claimId: 'dedup-other-1',
      errorType: 'network_error',
      attemptNumber: 2,
    });
    analytics.paymentConfirmed({ walletType: 'Freighter' });
    analytics.paymentConfirmed({ walletType: 'Freighter' });

    expect(dispatched()).toHaveBeenCalledTimes(6);
  });

  it('never dedups a §9.4 event that carries no usable claim_id', () => {
    mockPlausible();
    analytics.claimSucceeded({ claimId: '' });
    analytics.claimSucceeded({ claimId: '' });
    analytics.paymentCreated({ claimId: '', confirmationTimeMs: 10 });
    analytics.paymentCreated({ claimId: '', confirmationTimeMs: 10 });

    expect(dispatched()).toHaveBeenCalledTimes(4);
  });

  it('stays suppressed across consecutive duplicates', () => {
    mockPlausible();
    analytics.claimSucceeded({ claimId: 'dedup-repeat-1' });
    analytics.claimSucceeded({ claimId: 'dedup-repeat-1' });
    analytics.claimSucceeded({ claimId: 'dedup-repeat-1' });

    expect(dispatched()).toHaveBeenCalledTimes(1);
  });
});

describe('createDeduplicationStore (§9.4)', () => {
  it('reports the first sighting of a key as new', () => {
    const store = createDeduplicationStore(10, 1_000);
    expect(store.isDuplicate('claim-1', 0)).toBe(false);
    expect(store.size()).toBe(1);
  });

  it('reports a repeat sighting of a key as a duplicate', () => {
    const store = createDeduplicationStore(10, 1_000);
    store.isDuplicate('claim-1', 0);
    expect(store.isDuplicate('claim-1', 500)).toBe(true);
    expect(store.size()).toBe(1);
  });

  it('keeps a key alive for the whole TTL window and expires it afterwards', () => {
    const store = createDeduplicationStore(10, 1_000);
    store.isDuplicate('claim-1', 0);

    expect(store.isDuplicate('claim-1', 999)).toBe(true);
    expect(store.isDuplicate('claim-1', 1_000)).toBe(false);
  });

  it('never grows past maxEntries, evicting the least recently used key', () => {
    const store = createDeduplicationStore(2, 10_000);
    store.isDuplicate('a', 0);
    store.isDuplicate('b', 1);
    expect(store.size()).toBe(2);

    // Touching 'a' makes 'b' the least recently used entry.
    expect(store.isDuplicate('a', 2)).toBe(true);
    store.isDuplicate('c', 3);

    expect(store.size()).toBe(2);
    // 'b' was the least recently used, so 'b' is what got evicted.
    expect(store.isDuplicate('b', 4)).toBe(false);
    // 'c' survived the cap and is still deduplicated.
    expect(store.isDuplicate('c', 4)).toBe(true);
  });

  it('prunes expired entries as it goes, without a background timer', () => {
    const store = createDeduplicationStore(10, 1_000);
    store.isDuplicate('a', 0);
    store.isDuplicate('b', 5_000);
    expect(store.size()).toBe(1);
  });

  it('stays bounded under a flood of distinct keys', () => {
    const store = createDeduplicationStore();
    for (let i = 0; i < DEDUP_MAX_ENTRIES * 3; i++) {
      store.isDuplicate(`claim-${i}`, i);
    }
    expect(store.size()).toBe(DEDUP_MAX_ENTRIES);
  });

  it('exposes the documented bound and TTL defaults', () => {
    expect(DEDUP_MAX_ENTRIES).toBe(200);
    expect(DEDUP_TTL_MS).toBe(60 * 60 * 1000);
  });
});

describe('Plausible dispatch', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { plausible?: unknown }).plausible;
    delete (window as unknown as { posthog?: unknown }).posthog;
  });

  it('does not send to another provider when Plausible is unavailable', () => {
    const capture = vi.fn();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'development');
    (window as unknown as { posthog?: { capture: typeof capture } }).posthog = { capture };

    analytics.claimSucceeded({ claimId: 'claim-ph' });

    expect(capture).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      '[analytics] Plausible is unavailable; event was not sent.',
      'Claim Succeeded',
      expect.objectContaining({
        journey: 'recipient',
        claim_id: 'claim-ph',
        app_version: expect.any(String),
        device_type: expect.stringMatching(/^(mobile|tablet|desktop)$/),
      }),
    );
  });

  it('dispatches through Plausible when it is loaded', () => {
    const plausible = plausibleMock();
    const capture = vi.fn();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible =
      plausible;
    (window as unknown as { posthog?: { capture: typeof capture } }).posthog = { capture };

    analytics.claimPageViewed({ claimId: 'tok_123', entryChannel: 'direct' });

    expect(plausible).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
  });
});

describe('Send Form Field Changed (§4.2)', () => {
  afterEach(() => {
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  function emitted() {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;
    return plausible;
  }

  it('emits the spec event name with journey and field_name', () => {
    const plausible = emitted();
    analytics.sendFormFieldChanged({ fieldName: 'amount' });

    expect(plausible).toHaveBeenCalledTimes(1);
    const [name, options] = plausible.mock.calls[0]!;
    expect(name).toBe('Send Form Field Changed');
    expect(options.props).toEqual(
      expect.objectContaining({
        journey: 'sender',
        field_name: 'amount',
        platform: 'web',
        message_id: expect.any(String),
      }),
    );
  });

  it('attaches asset_type only for the asset field', () => {
    const plausible = emitted();
    analytics.sendFormFieldChanged({ fieldName: 'asset', assetType: 'USDC' });
    analytics.sendFormFieldChanged({ fieldName: 'amount', assetType: 'USDC' });

    const [asset, amount] = plausible.mock.calls.map((c) => c[1].props);
    expect(asset.asset_type).toBe('USDC');
    expect(amount).not.toHaveProperty('asset_type');
  });

  it('attaches expiry_days only for the expiration field, allowing null', () => {
    const plausible = emitted();
    analytics.sendFormFieldChanged({ fieldName: 'expiration', expiryDays: 7 });
    analytics.sendFormFieldChanged({ fieldName: 'expiration', expiryDays: null });
    analytics.sendFormFieldChanged({ fieldName: 'message', expiryDays: 7 });

    const [seven, never, message] = plausible.mock.calls.map((c) => c[1].props);
    expect(seven.expiry_days).toBe(7);
    expect(never.expiry_days).toBeNull();
    expect(message).not.toHaveProperty('expiry_days');
  });

  it('never carries the entered value', () => {
    const plausible = emitted();
    analytics.sendFormFieldChanged({ fieldName: 'recipient_name' });

    const props = plausible.mock.calls[0]![1].props as Record<string, unknown>;
    expect(Object.keys(props)).not.toContain('value');
    expect(Object.keys(props)).not.toContain('recipient_name');
  });
});

describe('Wallet Connected (§4.3)', () => {
  afterEach(() => {
    delete (window as unknown as { plausible?: unknown }).plausible;
  });

  it('emits the spec event name with journey and wallet_type', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.walletConnected({ walletType: 'Freighter' });

    expect(plausible).toHaveBeenCalledTimes(1);
    const [name, options] = plausible.mock.calls[0]!;
    expect(name).toBe('Wallet Connected');
    expect(options.props).toEqual(
      expect.objectContaining({
        journey: 'sender',
        wallet_type: 'Freighter',
        platform: 'web',
        message_id: expect.any(String),
      }),
    );
  });

  it('does not carry a public key or any claim_id', () => {
    const plausible = plausibleMock();
    (window as unknown as { plausible?: ReturnType<typeof plausibleMock> }).plausible = plausible;

    analytics.walletConnected({ walletType: 'Freighter' });

    const keys = Object.keys(plausible.mock.calls[0]![1].props as Record<string, unknown>);
    expect(keys).not.toContain('public_key');
    expect(keys).not.toContain('claim_id');
  });
});
