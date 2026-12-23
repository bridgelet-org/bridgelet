import { randomUUID } from 'node:crypto';
import { formatStroops, parseAmountToStroops, parseAsset, parseDecimalToStroops } from './amount.js';
import { BridgeletAccount, BridgeletClient, CreateAccountRequest } from './bridgelet-client.js';
import { DeliveryAdapter } from './delivery.js';
import { evaluatePolicy, Policy, PolicyDecision } from './policy.js';
import { StellarPayments } from './stellar.js';

export const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_LIST_LIMIT = 100;

export class ToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

export class PolicyRefusalError extends ToolError {
  constructor(decision: Extract<PolicyDecision, { allowed: false }>) {
    super(decision.code, `Payment refused by policy: ${decision.message}`);
    this.name = 'PolicyRefusalError';
  }
}

export class PaymentStepError extends ToolError {
  readonly summary: Record<string, unknown>;

  constructor(message: string, summary: Record<string, unknown>) {
    super('PAYMENT_FAILED', message);
    this.name = 'PaymentStepError';
    this.summary = summary;
  }
}

export interface CreatePaymentInput {
  amount: string;
  asset: string;
  recipient_email: string;
  reason?: string;
  expires_in_hours?: number;
}

export interface PaymentStatusInput {
  accountId: string;
}

export interface ListPaymentsInput {
  limit?: number;
}

export interface AgentServiceOptions {
  policy: Policy;
  walletAddress: string;
  client: Pick<BridgeletClient, 'getAccount' | 'createAccount' | 'listAccounts' | 'listAllAccounts'>;
  payments: Pick<StellarPayments, 'pay'>;
  delivery: DeliveryAdapter;
  now?: () => number;
  newRequestId?: () => string;
}

function assetDisplay(asset: string): string {
  try {
    return parseAsset(asset).canonical;
  } catch {
    return asset;
  }
}

function isoTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ToolError('INVALID_RESPONSE', 'Bridgelet SDK returned an invalid timestamp');
  }
  return date.toISOString();
}

export class AgentService {
  private readonly policy: Policy;
  private readonly walletAddress: string;
  private readonly client: AgentServiceOptions['client'];
  private readonly payments: AgentServiceOptions['payments'];
  private readonly delivery: DeliveryAdapter;
  private readonly now: () => number;
  private readonly newRequestId: () => string;
  private readonly reservations = new Map<string, bigint>();
  private budgetLock: Promise<void> = Promise.resolve();

  constructor(options: AgentServiceOptions) {
    if (options.walletAddress.length === 0) {
      throw new ToolError('CONFIG_ERROR', 'Agent wallet address is required');
    }
    this.policy = options.policy;
    this.walletAddress = options.walletAddress;
    this.client = options.client;
    this.payments = options.payments;
    this.delivery = options.delivery;
    this.now = options.now ?? Date.now;
    this.newRequestId = options.newRequestId ?? randomUUID;
  }

  async createPayment(input: CreatePaymentInput): Promise<Record<string, unknown>> {
    let amountStroops: bigint;
    let parsedAsset: ReturnType<typeof parseAsset>;
    try {
      amountStroops = parseAmountToStroops(input.amount);
      parsedAsset = parseAsset(input.asset);
    } catch (error) {
      throw new ToolError(
        'INVALID_INPUT',
        error instanceof Error ? error.message : 'Invalid payment input',
      );
    }
    const expiresInHours = input.expires_in_hours ?? this.policy.defaultExpiryHours;

    if (!Number.isFinite(expiresInHours) || expiresInHours < 1) {
      throw new ToolError(
        'INVALID_INPUT',
        'expires_in_hours must be at least 1 hour',
      );
    }
    if (expiresInHours > this.policy.maxExpiryHours) {
      throw new PolicyRefusalError({
        allowed: false,
        code: 'EXPIRY_TOO_LONG',
        message: `Expiry exceeds the policy maximum of ${this.policy.maxExpiryHours} hours`,
      });
    }

    const staticDecision = evaluatePolicy(this.policy, {
      amountStroops,
      asset: parsedAsset.canonical,
      recipientEmail: input.recipient_email,
      expiresInHours,
      spentTodayStroops: 0n,
      reservedStroops: 0n,
    });
    if (!staticDecision.allowed) {
      throw new PolicyRefusalError(staticDecision);
    }

    const reservation = await this.reserveBudget({
      amountStroops,
      asset: parsedAsset.canonical,
      recipientEmail: input.recipient_email,
      expiresInHours,
    });

    try {
      const requestId = this.newRequestId();
      const expiresInSeconds = Math.round(expiresInHours * 3600);
      if (expiresInSeconds < 3600 || expiresInSeconds > 2_592_000) {
        throw new ToolError(
          'INVALID_INPUT',
          'expires_in_hours must resolve to between 1 hour and 30 days',
        );
      }

      const createRequest: CreateAccountRequest = {
        fundingSource: this.walletAddress,
        recovery_address: this.walletAddress,
        amount: input.amount,
        asset_code: parsedAsset.isNative ? 'native' : parsedAsset.code,
        ...(parsedAsset.isNative ? {} : { asset_issuer: parsedAsset.issuer }),
        expiresIn: expiresInSeconds,
        metadata: {
          source: 'agent-mcp',
          requestId,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      };

      const account = await this.client.createAccount(createRequest, requestId);
      const summary = this.summaryFor(account, parsedAsset.canonical);

      if (!account.claimUrl) {
        throw new ToolError(
          'INVALID_RESPONSE',
          'Bridgelet SDK did not return a claim URL for the new account',
        );
      }

      try {
        await this.payments.pay({
          destination: account.publicKey,
          asset: parsedAsset.canonical,
          amount: input.amount,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Unknown payment error';
        throw new PaymentStepError(
          `Payment failed after account ${account.accountId} was created: ${detail}. ` +
            'The account will expire and funds will be reclaimed to the agent address; do not retry blindly.',
          {
            ...summary,
            payment: 'failed',
            delivery: 'not_attempted',
          },
        );
      }

      const delivery = await this.delivery.deliver({
        claimUrl: account.claimUrl,
        recipientEmail: input.recipient_email,
        amount: account.amount,
        assetCode: parsedAsset.code,
      });

      return {
        ...summary,
        delivery: delivery.status,
        ...(delivery.status === 'failed' && delivery.reason
          ? { deliveryReason: delivery.reason }
          : {}),
      };
    } finally {
      await this.releaseBudget(reservation);
    }
  }

  async getPaymentStatus(input: PaymentStatusInput): Promise<Record<string, unknown>> {
    if (!ACCOUNT_ID_PATTERN.test(input.accountId)) {
      throw new ToolError('INVALID_INPUT', 'accountId is not a valid account identifier');
    }
    const account = await this.client.getAccount(input.accountId);
    return {
      accountId: account.accountId,
      status: account.status,
      amount: account.amount,
      asset: assetDisplay(account.asset),
    };
  }

  async listPayments(input: ListPaymentsInput = {}): Promise<Record<string, unknown>> {
    const limit = input.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      throw new ToolError(
        'INVALID_INPUT',
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      );
    }
    const result = await this.client.listAccounts(limit);
    return {
      accounts: result.accounts.map((account) => ({
        accountId: account.accountId,
        status: account.status,
        amount: account.amount,
        asset: assetDisplay(account.asset),
        expiresAt: account.expiresAt,
      })),
      total: result.total,
    };
  }

  async getBudget(): Promise<Record<string, unknown>> {
    const accounts = await this.client.listAllAccounts();
    const spent = this.spendByAsset(accounts);
    const perPaymentCap: Record<string, string> = {};
    const dailyBudget: Record<
      string,
      { limit: string; spent: string; reserved: string; remaining: string }
    > = {};

    for (const [asset, limits] of this.policy.assets) {
      const spentStroops = spent.get(asset) ?? 0n;
      const reservedStroops = this.reservations.get(asset) ?? 0n;
      const used = spentStroops + reservedStroops;
      const remaining =
        used >= limits.dailyBudget ? 0n : limits.dailyBudget - used;
      perPaymentCap[asset] = formatStroops(limits.perPaymentCap);
      dailyBudget[asset] = {
        limit: formatStroops(limits.dailyBudget),
        spent: formatStroops(spentStroops),
        reserved: formatStroops(reservedStroops),
        remaining: formatStroops(remaining),
      };
    }

    return {
      perPaymentCap,
      dailyBudget,
      rollingWindowHours: 24,
    };
  }

  private summaryFor(
    account: BridgeletAccount,
    asset: string,
  ): Record<string, unknown> {
    return {
      accountId: account.accountId,
      status: account.status,
      amount: account.amount,
      asset,
      expiresAt: isoTimestamp(account.expiresAt),
    };
  }

  private async reserveBudget(input: {
    amountStroops: bigint;
    asset: string;
    recipientEmail: string;
    expiresInHours: number;
  }): Promise<{ asset: string; amountStroops: bigint }> {
    return this.withBudgetLock(async () => {
      const accounts = await this.client.listAllAccounts();
      const spent = this.spendByAsset(accounts);
      const reserved = this.reservations.get(input.asset) ?? 0n;
      const decision = evaluatePolicy(this.policy, {
        amountStroops: input.amountStroops,
        asset: input.asset,
        recipientEmail: input.recipientEmail,
        expiresInHours: input.expiresInHours,
        spentTodayStroops: spent.get(input.asset) ?? 0n,
        reservedStroops: reserved,
      });
      if (!decision.allowed) {
        throw new PolicyRefusalError(decision);
      }

      this.reservations.set(input.asset, reserved + input.amountStroops);
      return { asset: input.asset, amountStroops: input.amountStroops };
    });
  }

  private async releaseBudget(reservation: {
    asset: string;
    amountStroops: bigint;
  }): Promise<void> {
    await this.withBudgetLock(async () => {
      const current = this.reservations.get(reservation.asset) ?? 0n;
      const next = current - reservation.amountStroops;
      if (next > 0n) {
        this.reservations.set(reservation.asset, next);
      } else {
        this.reservations.delete(reservation.asset);
      }
    });
  }

  private async withBudgetLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.budgetLock;
    let release!: () => void;
    this.budgetLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private spendByAsset(accounts: BridgeletAccount[]): Map<string, bigint> {
    const cutoff = this.now() - DAILY_WINDOW_MS;
    const spent = new Map<string, bigint>();

    for (const account of accounts) {
      if (account.createdAt) {
        const createdMs = new Date(account.createdAt).getTime();
        if (Number.isFinite(createdMs) && createdMs < cutoff) continue;
      }

      let asset: string;
      let amount: bigint;
      try {
        asset = parseAsset(account.asset).canonical;
        amount = parseDecimalToStroops(account.amount);
      } catch {
        throw new ToolError(
          'INVALID_RESPONSE',
          'Bridgelet SDK returned invalid spending history',
        );
      }
      spent.set(asset, (spent.get(asset) ?? 0n) + amount);
    }
    return spent;
  }
}
