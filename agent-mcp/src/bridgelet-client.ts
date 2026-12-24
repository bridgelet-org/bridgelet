import {
  Networks,
  Transaction,
  TransactionBuilder,
  Keypair,
} from '@stellar/stellar-sdk';

export interface BridgeletAccount {
  accountId: string;
  publicKey: string;
  claimUrl: string | null;
  amount: string;
  asset: string;
  status: string;
  expiresAt: string;
  createdAt?: string;
}

export interface CreateAccountRequest {
  fundingSource: string;
  recovery_address: string;
  amount: string;
  asset_code?: string;
  asset_issuer?: string;
  expiresIn: number;
  metadata: Record<string, unknown>;
}

export interface BridgeletAccountList {
  accounts: BridgeletAccount[];
  total: number;
}

export class BridgeletApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'BridgeletApiError';
    this.status = status;
  }
}

type FetchLike = typeof fetch;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asIsoDate(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (typeof value !== 'string' && !(value instanceof Date)) {
    throw new BridgeletApiError(502, `Bridgelet SDK returned an invalid ${field}`);
  }
  if (Number.isNaN(date.getTime())) {
    throw new BridgeletApiError(502, `Bridgelet SDK returned an invalid ${field}`);
  }
  return date.toISOString();
}

export function parseAccount(
  raw: unknown,
  options: { requireClaimUrl?: boolean } = {},
): BridgeletAccount {
  if (!isRecord(raw)) {
    throw new BridgeletApiError(502, 'Bridgelet SDK returned an invalid account');
  }

  const accountId = raw['accountId'];
  const publicKey = raw['publicKey'];
  const claimUrl = raw['claimUrl'];
  const amount = raw['amount'];
  const asset = raw['asset'];
  const status = raw['status'];
  const expiresAt = raw['expiresAt'];
  const createdAt = raw['createdAt'];

  if (
    typeof accountId !== 'string' ||
    accountId.length === 0 ||
    typeof publicKey !== 'string' ||
    publicKey.length === 0 ||
    typeof amount !== 'string' ||
    typeof asset !== 'string' ||
    typeof status !== 'string' ||
    status.length === 0
  ) {
    throw new BridgeletApiError(502, 'Bridgelet SDK returned an invalid account');
  }

  if (
    claimUrl !== null &&
    claimUrl !== undefined &&
    typeof claimUrl !== 'string'
  ) {
    throw new BridgeletApiError(502, 'Bridgelet SDK returned an invalid claim URL');
  }
  if (options.requireClaimUrl && (typeof claimUrl !== 'string' || claimUrl.length === 0)) {
    throw new BridgeletApiError(
      502,
      'Bridgelet SDK did not return a claim URL for the new account',
    );
  }

  const account: BridgeletAccount = {
    accountId,
    publicKey,
    claimUrl: typeof claimUrl === 'string' ? claimUrl : null,
    amount,
    asset,
    status,
    expiresAt: asIsoDate(expiresAt, 'expiresAt'),
  };

  if (createdAt !== undefined) {
    account.createdAt = asIsoDate(createdAt, 'createdAt');
  }

  return account;
}

const SAFE_STATUS_HINTS: Record<number, string> = {
  400: 'invalid request',
  401: 'authentication failed',
  403: 'not authorized',
  404: 'not found',
  409: 'conflict',
  429: 'rate limited',
};

async function mapErrorResponse(
  response: Response,
  operation: string,
): Promise<BridgeletApiError> {
  const hint = SAFE_STATUS_HINTS[response.status];
  return new BridgeletApiError(
    response.status,
    `${operation} failed (HTTP ${response.status})${hint ? `: ${hint}` : ''}`,
  );
}

export interface BridgeletClientOptions {
  baseUrl: string;
  networkPassphrase: string;
  keypair: Keypair;
  fetchImpl?: FetchLike;
  now?: () => number;
  refreshMarginMs?: number;
}

export class BridgeletClient {
  private readonly baseUrl: string;
  private readonly networkPassphrase: string;
  private readonly keypair: Keypair;
  private readonly address: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly refreshMarginMs: number;
  private cachedToken: { value: string; expiresAtMs: number } | null = null;
  private signInInFlight: Promise<{ value: string; expiresAtMs: number }> | null =
    null;

  constructor(options: BridgeletClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.networkPassphrase = options.networkPassphrase;
    this.keypair = options.keypair;
    this.address = options.keypair.publicKey();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.refreshMarginMs = options.refreshMarginMs ?? 60_000;
  }

  async getAccount(accountId: string): Promise<BridgeletAccount> {
    const response = await this.authorizedFetch(
      `/accounts/${encodeURIComponent(accountId)}`,
      { method: 'GET' },
    );
    return parseAccount(await this.readJson(response, 'Get payment status'));
  }

  async createAccount(
    request: CreateAccountRequest,
    requestId?: string,
  ): Promise<BridgeletAccount> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (requestId) headers['X-Request-Id'] = requestId;

    const response = await this.authorizedFetch('/accounts', {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
    });
    return parseAccount(await this.readJson(response, 'Create payment'), {
      requireClaimUrl: true,
    });
  }

  async rotateClaimLink(accountId: string): Promise<{ claimUrl: string }> {
    const response = await this.authorizedFetch(
      `/accounts/${encodeURIComponent(accountId)}/claim-link`,
      { method: 'POST' },
    );
    const raw = await this.readJson(response, 'Resend claim email');
    if (
      !isRecord(raw) ||
      typeof raw['claimUrl'] !== 'string' ||
      raw['claimUrl'].length === 0
    ) {
      throw new BridgeletApiError(
        502,
        'Bridgelet SDK returned an invalid claim link',
      );
    }
    return { claimUrl: raw['claimUrl'] };
  }

  async listAccounts(limit = 20): Promise<BridgeletAccountList> {
    const response = await this.authorizedFetch(
      `/accounts?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET' },
    );
    const raw = await this.readJson(response, 'List payments');
    if (!isRecord(raw) || !Array.isArray(raw['accounts'])) {
      throw new BridgeletApiError(502, 'Bridgelet SDK returned an invalid account list');
    }
    const accounts = raw['accounts'].map((account) => parseAccount(account));
    const totalRaw = raw['total'];
    const total =
      typeof totalRaw === 'number' && Number.isFinite(totalRaw)
        ? totalRaw
        : accounts.length;
    return { accounts, total };
  }

  async listAllAccounts(): Promise<BridgeletAccount[]> {
    const all: BridgeletAccount[] = [];
    let offset = 0;

    for (let page = 0; page < 100; page += 1) {
      const response = await this.authorizedFetch(
        `/accounts?limit=100&offset=${offset}`,
        { method: 'GET' },
      );
      const raw = await this.readJson(response, 'List payments');
      if (!isRecord(raw) || !Array.isArray(raw['accounts'])) {
        throw new BridgeletApiError(
          502,
          'Bridgelet SDK returned an invalid account list',
        );
      }
      const accounts = raw['accounts'].map((account) => parseAccount(account));
      all.push(...accounts);
      const total =
        typeof raw['total'] === 'number' && Number.isFinite(raw['total'])
          ? raw['total']
          : all.length;

      if (accounts.length === 0 || all.length >= total) {
        return all;
      }
      offset += accounts.length;
    }

    return all;
  }

  private async authorizedFetch(
    path: string,
    init: RequestInit,
    authRetried = false,
  ): Promise<Response> {
    const token = await this.getValidToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (response.status === 401 && !authRetried) {
      this.invalidateToken(token);
      return this.authorizedFetch(path, init, true);
    }
    if (response.status === 401) {
      throw new BridgeletApiError(
        401,
        'Bridgelet SDK authentication failed after one re-sign-in',
      );
    }
    return response;
  }

  private async getValidToken(): Promise<string> {
    if (
      this.cachedToken &&
      this.now() < this.cachedToken.expiresAtMs - this.refreshMarginMs
    ) {
      return this.cachedToken.value;
    }

    if (!this.signInInFlight) {
      this.signInInFlight = this.performSignIn().finally(() => {
        this.signInInFlight = null;
      });
    }
    const token = await this.signInInFlight;
    return token.value;
  }

  private invalidateToken(failedToken: string): void {
    if (this.cachedToken?.value === failedToken) {
      this.cachedToken = null;
    }
  }

  private async performSignIn(): Promise<{
    value: string;
    expiresAtMs: number;
  }> {
    const challenge = await this.unauthenticatedJson('/auth/challenge', {
      address: this.address,
    });
    if (
      !isRecord(challenge) ||
      typeof challenge['challenge'] !== 'string' ||
      typeof challenge['expiresAt'] !== 'string'
    ) {
      throw new BridgeletApiError(
        502,
        'Bridgelet SDK returned an invalid authentication challenge',
      );
    }

    let signedChallenge: string;
    try {
      const transaction = TransactionBuilder.fromXdr(
        challenge['challenge'],
        this.networkPassphrase,
      );
      if (!(transaction instanceof Transaction)) {
        throw new Error('not a transaction');
      }
      transaction.sign(this.keypair);
      signedChallenge = transaction.toXDR();
    } catch {
      throw new BridgeletApiError(
        502,
        'Bridgelet SDK returned an invalid authentication challenge',
      );
    }

    const verified = await this.unauthenticatedJson('/auth/verify', {
      address: this.address,
      signedChallenge,
    });
    if (
      !isRecord(verified) ||
      typeof verified['token'] !== 'string' ||
      verified['token'].length === 0
    ) {
      throw new BridgeletApiError(
        502,
        'Bridgelet SDK returned an invalid sender token',
      );
    }

    const expiresAtRaw = verified['expiresAt'];
    const expiresAtMs =
      typeof expiresAtRaw === 'string' ? Date.parse(expiresAtRaw) : NaN;
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= this.now()) {
      throw new BridgeletApiError(
        502,
        'Bridgelet SDK returned an invalid sender token expiry',
      );
    }

    const token = { value: verified['token'], expiresAtMs };
    this.cachedToken = token;
    return token;
  }

  private async unauthenticatedJson(
    path: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw await mapErrorResponse(response, 'Bridgelet SDK sign-in');
    }
    return this.readJson(response, 'Bridgelet SDK sign-in');
  }

  private async readJson(
    response: Response,
    operation: string,
  ): Promise<unknown> {
    if (!response.ok) {
      throw await mapErrorResponse(response, operation);
    }
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new BridgeletApiError(
        502,
        `${operation} received an invalid JSON response`,
      );
    }
  }
}

export function networkPassphraseFor(
  network: 'testnet' | 'mainnet',
): string {
  return network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
}
