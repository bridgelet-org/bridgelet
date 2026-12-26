import { randomUUID } from "node:crypto";
import {
  formatStroops,
  parseAmountToStroops,
  parseAsset,
  parseDecimalToStroops,
} from "./amount.js";
import { AuditLog } from "./audit.js";
import {
  BridgeletAccount,
  BridgeletApiError,
  BridgeletClient,
  CreateAccountRequest,
} from "./bridgelet-client.js";
import { DeliveryAdapter } from "./delivery.js";
import { PauseSwitch } from "./pause.js";
import {
  evaluatePolicy,
  isRecipientAllowed,
  Policy,
  PolicyDecision,
} from "./policy.js";
import {
  AgentStateStore,
  ApprovalRecord,
  DEFAULT_RESERVATION_TTL_MS,
  paymentRequestFingerprint,
  pruneExpiredReservations,
  ReservationRecord,
  resolveStateDir,
  StoredPaymentRequest,
} from "./state.js";
import { StellarPaymentError, StellarPayments } from "./stellar.js";

export const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PAYMENT_CONFIRM_TIMEOUT_MS = 60_000;
export const DEFAULT_PAYMENT_CONFIRM_POLL_INTERVAL_MS = 500;
const PENDING_CLAIM_STATUS = "pending_claim";
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_LIST_LIMIT = 100;

export class ToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export class PolicyRefusalError extends ToolError {
  constructor(decision: Extract<PolicyDecision, { allowed: false }>) {
    super(decision.code, `Payment refused by policy: ${decision.message}`);
    this.name = "PolicyRefusalError";
  }
}

export class PaymentStepError extends ToolError {
  readonly summary: Record<string, unknown>;

  constructor(message: string, summary: Record<string, unknown>) {
    super("PAYMENT_FAILED", message);
    this.name = "PaymentStepError";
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

export interface ResendClaimEmailInput {
  accountId: string;
}

export interface ListPaymentsInput {
  limit?: number;
}

export interface ListAuditInput {
  limit?: number;
}

export interface AgentServiceOptions {
  policy: Policy;
  walletAddress: string;
  client: Pick<
    BridgeletClient,
    | "getAccount"
    | "createAccount"
    | "rotateClaimLink"
    | "listAccounts"
    | "listAllAccounts"
  >;
  payments: Pick<StellarPayments, "pay">;
  delivery: DeliveryAdapter;
  stateDir?: string;
  stateStore?: AgentStateStore;
  auditLog?: AuditLog;
  pauseSwitch?: PauseSwitch;
  reservationTtlMs?: number;
  confirmTimeoutMs?: number;
  confirmPollIntervalMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
  newRequestId?: () => string;
  newReservationId?: () => string;
  newApprovalId?: () => string;
}

type ReserveBudgetOutcome =
  | { kind: "reserved"; reservation: ReservationRecord }
  | { kind: "pending_approval"; requestId: string }
  | { kind: "expired_approval"; requestId: string };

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
    throw new ToolError(
      "INVALID_RESPONSE",
      "Bridgelet SDK returned an invalid timestamp",
    );
  }
  return date.toISOString();
}

interface ToolAuditDetails {
  amount?: string;
  asset?: string;
  recipientDomain?: string;
  requestId?: string;
  accountId?: string;
}

const AUDIT_DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const AUDIT_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function auditAmount(value: unknown): string | undefined {
  return typeof value === "string" && /^\d+(?:\.\d{1,7})?$/.test(value)
    ? value
    : undefined;
}

function auditAsset(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return parseAsset(value).canonical;
  } catch {
    return undefined;
  }
}

function auditIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && AUDIT_IDENTIFIER_PATTERN.test(value)
    ? value
    : undefined;
}

function auditRecipientDomain(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 0) return undefined;
  const domain = normalized.slice(at + 1);
  return AUDIT_DOMAIN_PATTERN.test(domain) ? domain : undefined;
}

function auditDetailsFromInput(input: unknown): ToolAuditDetails {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {};
  }
  const record = input as Record<string, unknown>;
  const amount = auditAmount(record["amount"]);
  const asset = auditAsset(record["asset"]);
  const recipientDomain = auditRecipientDomain(record["recipient_email"]);
  const accountId = auditIdentifier(record["accountId"]);
  return {
    ...(amount !== undefined ? { amount } : {}),
    ...(asset !== undefined ? { asset } : {}),
    ...(recipientDomain !== undefined ? { recipientDomain } : {}),
    ...(accountId !== undefined ? { accountId } : {}),
  };
}

function mergeAuditResult(details: ToolAuditDetails, result: unknown): void {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return;
  }
  const record = result as Record<string, unknown>;
  details.amount ??= auditAmount(record["amount"]);
  details.asset ??= auditAsset(record["asset"]);
  details.accountId ??= auditIdentifier(record["accountId"]);
  details.requestId ??= auditIdentifier(record["requestId"]);
}

function setAuditRecipient(details: ToolAuditDetails, email: string): void {
  details.recipientDomain = auditRecipientDomain(email);
}

function auditReasonForError(error: unknown): string {
  if (error instanceof ToolError) return error.code;
  if (error instanceof BridgeletApiError) return "SDK_ERROR";
  if (error instanceof StellarPaymentError) return "PAYMENT_FAILED";
  return "INTERNAL_ERROR";
}

export class AgentService {
  private readonly policy: Policy;
  private readonly walletAddress: string;
  private readonly client: AgentServiceOptions["client"];
  private readonly payments: AgentServiceOptions["payments"];
  private readonly delivery: DeliveryAdapter;
  private readonly stateStore: AgentStateStore;
  private readonly auditLog: AuditLog;
  private readonly pauseSwitch: PauseSwitch;
  private readonly reservationTtlMs: number;
  private readonly confirmTimeoutMs: number;
  private readonly confirmPollIntervalMs: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly now: () => number;
  private readonly newRequestId: () => string;
  private readonly newReservationId: () => string;
  private readonly newApprovalId: () => string;

  constructor(options: AgentServiceOptions) {
    if (options.walletAddress.length === 0) {
      throw new ToolError("CONFIG_ERROR", "Agent wallet address is required");
    }
    const reservationTtlMs =
      options.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS;
    if (!Number.isFinite(reservationTtlMs) || reservationTtlMs <= 0) {
      throw new ToolError(
        "CONFIG_ERROR",
        "reservationTtlMs must be a positive number of milliseconds",
      );
    }
    this.policy = options.policy;
    this.walletAddress = options.walletAddress;
    this.client = options.client;
    this.payments = options.payments;
    this.delivery = options.delivery;
    this.stateStore =
      options.stateStore ??
      new AgentStateStore(options.stateDir ?? resolveStateDir());
    this.auditLog = options.auditLog ?? new AuditLog(this.stateStore.directory);
    this.pauseSwitch =
      options.pauseSwitch ?? new PauseSwitch(this.stateStore.directory);
    this.reservationTtlMs = reservationTtlMs;
    this.confirmTimeoutMs =
      options.confirmTimeoutMs !== undefined &&
      Number.isFinite(options.confirmTimeoutMs) &&
      options.confirmTimeoutMs >= 0
        ? options.confirmTimeoutMs
        : DEFAULT_PAYMENT_CONFIRM_TIMEOUT_MS;
    this.confirmPollIntervalMs =
      options.confirmPollIntervalMs !== undefined &&
      Number.isFinite(options.confirmPollIntervalMs) &&
      options.confirmPollIntervalMs > 0
        ? options.confirmPollIntervalMs
        : DEFAULT_PAYMENT_CONFIRM_POLL_INTERVAL_MS;
    this.sleep =
      options.sleep ??
      ((milliseconds: number) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.now = options.now ?? Date.now;
    this.newRequestId = options.newRequestId ?? randomUUID;
    this.newReservationId = options.newReservationId ?? randomUUID;
    this.newApprovalId = options.newApprovalId ?? randomUUID;
  }

  getAuditLog(): AuditLog {
    return this.auditLog;
  }

  async createPayment(
    input: CreatePaymentInput,
  ): Promise<Record<string, unknown>> {
    return this.runAudited("create_payment", input, async (_details) => {
      let amountStroops: bigint;
      let parsedAsset: ReturnType<typeof parseAsset>;
      try {
        amountStroops = parseAmountToStroops(input.amount);
        parsedAsset = parseAsset(input.asset);
      } catch (error) {
        throw new ToolError(
          "INVALID_INPUT",
          error instanceof Error ? error.message : "Invalid payment input",
        );
      }
      const expiresInHours =
        input.expires_in_hours ?? this.policy.defaultExpiryHours;

      if (!Number.isFinite(expiresInHours) || expiresInHours < 1) {
        throw new ToolError(
          "INVALID_INPUT",
          "expires_in_hours must be at least 1 hour",
        );
      }
      if (expiresInHours > this.policy.maxExpiryHours) {
        throw new PolicyRefusalError({
          allowed: false,
          code: "EXPIRY_TOO_LONG",
          message: `Expiry exceeds the policy maximum of ${this.policy.maxExpiryHours} hours`,
        });
      }
      if (
        typeof input.recipient_email !== "string" ||
        input.recipient_email.length > 254 ||
        !EMAIL_PATTERN.test(input.recipient_email)
      ) {
        throw new ToolError(
          "INVALID_INPUT",
          "recipient_email must be a valid email address",
        );
      }
      if (
        input.reason !== undefined &&
        (typeof input.reason !== "string" || input.reason.length > 500)
      ) {
        throw new ToolError(
          "INVALID_INPUT",
          "reason must be a string of at most 500 characters",
        );
      }

      const requestFingerprint = paymentRequestFingerprint({
        walletAddress: this.walletAddress,
        amountStroops,
        asset: parsedAsset.canonical,
        recipientEmail: input.recipient_email,
        expiresInHours,
      });
      const storedRequest: StoredPaymentRequest = {
        amount: input.amount,
        asset: parsedAsset.canonical,
        recipientEmail: input.recipient_email,
        expiresInHours,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      };

      const staticDecision = evaluatePolicy(this.policy, {
        amountStroops,
        asset: parsedAsset.canonical,
        recipientEmail: input.recipient_email,
        expiresInHours,
        spentTodayStroops: 0n,
        reservedStroops: 0n,
      });
      let requiresApproval = false;
      if (!staticDecision.allowed) {
        if (staticDecision.code !== "APPROVAL_REQUIRED") {
          throw new PolicyRefusalError(staticDecision);
        }
        requiresApproval = true;
      }

      const budgetOutcome = await this.reserveBudget({
        amountStroops,
        asset: parsedAsset.canonical,
        recipientEmail: input.recipient_email,
        expiresInHours,
        ...(requiresApproval
          ? {
              approval: {
                fingerprint: requestFingerprint,
                request: storedRequest,
              },
            }
          : {}),
      });
      if (budgetOutcome.kind === "pending_approval") {
        return this.pendingApprovalResult(
          budgetOutcome.requestId,
          input,
          parsedAsset.canonical,
          expiresInHours,
        );
      }
      if (budgetOutcome.kind === "expired_approval") {
        throw new PolicyRefusalError({
          allowed: false,
          code: "APPROVAL_EXPIRED",
          message:
            "The previous approval has expired; a new human approval is required",
        });
      }
      const reservation = budgetOutcome.reservation;

      try {
        const requestId = this.newRequestId();
        const expiresInSeconds = Math.round(expiresInHours * 3600);
        if (expiresInSeconds < 3600 || expiresInSeconds > 2_592_000) {
          throw new ToolError(
            "INVALID_INPUT",
            "expires_in_hours must resolve to between 1 hour and 30 days",
          );
        }

        const createRequest: CreateAccountRequest = {
          fundingSource: this.walletAddress,
          recovery_address: this.walletAddress,
          amount: input.amount,
          ...(parsedAsset.isNative
            ? {}
            : {
                asset_code: parsedAsset.code,
                asset_issuer: parsedAsset.issuer,
              }),
          expiresIn: expiresInSeconds,
          metadata: {
            source: "agent-mcp",
            requestId,
            ...(input.reason ? { reason: input.reason } : {}),
          },
        };

        const account = await this.client.createAccount(
          createRequest,
          requestId,
        );
        const summary = this.summaryFor(account, parsedAsset.canonical);

        if (!account.claimUrl) {
          throw new ToolError(
            "INVALID_RESPONSE",
            "Bridgelet SDK did not return a claim URL for the new account",
          );
        }

        try {
          await this.payments.pay({
            destination: account.publicKey,
            asset: parsedAsset.canonical,
            amount: input.amount,
          });
        } catch (error) {
          const detail =
            error instanceof Error ? error.message : "Unknown payment error";
          throw new PaymentStepError(
            `Payment failed after account ${account.accountId} was created: ${detail}. ` +
              "The account will expire and funds will be reclaimed to the agent address; do not retry blindly.",
            {
              ...summary,
              payment: "failed",
              delivery: "not_attempted",
            },
          );
        }

        const paymentConfirmed = await this.waitForPendingClaim(
          account.accountId,
        );

        await this.stateStore.rememberDeliveryRecipient({
          accountId: account.accountId,
          recipientEmail: input.recipient_email,
          amount: account.amount,
          assetCode: parsedAsset.code,
          createdAt: this.now(),
        });

        const delivery = await this.delivery.deliver({
          claimUrl: account.claimUrl,
          recipientEmail: input.recipient_email,
          amount: account.amount,
          assetCode: parsedAsset.code,
        });

        return {
          ...summary,
          delivery: delivery.status,
          ...(delivery.status === "failed" && delivery.reason
            ? { deliveryReason: delivery.reason }
            : {}),
          ...(paymentConfirmed
            ? {}
            : { deliveryNote: "payment still confirming" }),
        };
      } finally {
        await this.releaseBudget(reservation);
      }
    });
  }

  async resendClaimEmail(
    input: ResendClaimEmailInput,
  ): Promise<Record<string, unknown>> {
    return this.runAudited("resend_claim_email", input, async (details) => {
      if (!ACCOUNT_ID_PATTERN.test(input.accountId)) {
        throw new ToolError(
          "INVALID_INPUT",
          "accountId is not a valid account identifier",
        );
      }
      const recipient = await this.stateStore.getDeliveryRecipient(
        input.accountId,
      );
      if (!recipient) {
        throw new ToolError(
          "RECIPIENT_NOT_FOUND",
          "No recipient email is recorded for this account; create the payment first",
        );
      }
      setAuditRecipient(details, recipient.recipientEmail);
      details.amount ??= auditAmount(recipient.amount);
      details.asset ??= auditAsset(recipient.assetCode);
      if (!isRecipientAllowed(this.policy, recipient.recipientEmail)) {
        throw new PolicyRefusalError({
          allowed: false,
          code: "RECIPIENT_NOT_ALLOWED",
          message:
            this.policy.allowedRecipients.length === 0
              ? "No recipients are allowed by policy"
              : "Recipient is not allowed by policy",
        });
      }

      const rotated = await this.client.rotateClaimLink(input.accountId);
      if (!rotated.claimUrl) {
        throw new ToolError(
          "INVALID_RESPONSE",
          "Bridgelet SDK did not return a claim URL for the new account",
        );
      }
      const delivery = await this.delivery.deliver({
        claimUrl: rotated.claimUrl,
        recipientEmail: recipient.recipientEmail,
        amount: recipient.amount,
        assetCode: recipient.assetCode,
      });
      return {
        accountId: input.accountId,
        delivery: delivery.status,
        ...(delivery.status === "failed" && delivery.reason
          ? { deliveryReason: delivery.reason }
          : {}),
      };
    });
  }

  async getPaymentStatus(
    input: PaymentStatusInput,
  ): Promise<Record<string, unknown>> {
    return this.runAudited("get_payment_status", input, async () => {
      if (!ACCOUNT_ID_PATTERN.test(input.accountId)) {
        throw new ToolError(
          "INVALID_INPUT",
          "accountId is not a valid account identifier",
        );
      }
      const account = await this.client.getAccount(input.accountId);
      return {
        accountId: account.accountId,
        status: account.status,
        amount: account.amount,
        asset: assetDisplay(account.asset),
      };
    });
  }

  async listPayments(
    input: ListPaymentsInput = {},
  ): Promise<Record<string, unknown>> {
    return this.runAudited("list_payments", input, async () => {
      const limit = input.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
        throw new ToolError(
          "INVALID_INPUT",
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
    });
  }

  async getBudget(): Promise<Record<string, unknown>> {
    return this.runAudited("get_budget", {}, async () => {
      const accounts = await this.client.listAllAccounts();
      const spent = this.spendByAsset(accounts);
      const activeReservations = await this.stateStore.getActiveReservations(
        this.now(),
      );
      const reserved = new Map<string, bigint>();
      for (const reservation of activeReservations) {
        reserved.set(
          reservation.asset,
          (reserved.get(reservation.asset) ?? 0n) +
            BigInt(reservation.amountStroops),
        );
      }
      const perPaymentCap: Record<string, string> = {};
      const dailyBudget: Record<
        string,
        { limit: string; spent: string; reserved: string; remaining: string }
      > = {};

      for (const [asset, limits] of this.policy.assets) {
        const spentStroops = spent.get(asset) ?? 0n;
        const reservedStroops = reserved.get(asset) ?? 0n;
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
    });
  }

  async listAudit(
    input: ListAuditInput = {},
  ): Promise<Record<string, unknown>> {
    return this.runAudited(
      "list_audit",
      input,
      async () => {
        const limit = input.limit ?? 20;
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
          throw new ToolError(
            "INVALID_INPUT",
            `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
          );
        }
        const log = this.auditLog.list(limit);
        return {
          entries: log.entries,
          total: log.total,
          limit: log.limit,
        };
      },
      { allowWhenPaused: true },
    );
  }

  private async runAudited<T extends Record<string, unknown>>(
    tool: string,
    input: unknown,
    operation: (details: ToolAuditDetails) => Promise<T>,
    options: { allowWhenPaused?: boolean } = {},
  ): Promise<T> {
    const details = auditDetailsFromInput(input);
    try {
      if (!options.allowWhenPaused && this.pauseSwitch.isPaused()) {
        throw new ToolError(
          "AGENT_PAUSED",
          `Agent is paused; ${tool} is disabled until resumed with bridgelet-agent resume`,
        );
      }
      await this.enforceRateLimit(tool);
      const result = await operation(details);
      mergeAuditResult(details, result);
      const needsApproval = result["status"] === "approval_required";
      this.auditLog.recordDecision({
        tool,
        decision: needsApproval ? "needs_approval" : "allowed",
        reasonCode: needsApproval ? "APPROVAL_REQUIRED" : "ALLOWED",
        ...details,
      });
      return result;
    } catch (error) {
      if (error instanceof PaymentStepError) {
        mergeAuditResult(details, error.summary);
      }
      this.auditLog.recordDecision({
        tool,
        decision: "refused",
        reasonCode: auditReasonForError(error),
        ...details,
      });
      throw error;
    }
  }

  private async enforceRateLimit(tool: string): Promise<void> {
    const limit = this.policy.rateLimits.get(tool);
    if (!limit) return;
    const allowed = await this.stateStore.consumeRateLimit({
      tool,
      now: this.now(),
      maxCalls: limit.maxCalls,
      windowMs: limit.windowMs,
    });
    if (!allowed) {
      throw new ToolError(
        "RATE_LIMITED",
        `Rate limit exceeded for ${tool}: at most ${limit.maxCalls} calls per ${limit.windowMs} ms`,
      );
    }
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

  private pendingApprovalResult(
    requestId: string,
    input: CreatePaymentInput,
    asset: string,
    expiresInHours: number,
  ): Record<string, unknown> {
    return {
      status: "approval_required",
      code: "APPROVAL_REQUIRED",
      approvalRequired: true,
      requestId,
      message: "Payment needs human approval",
      amount: input.amount,
      asset,
      recipient_email: input.recipient_email,
      expires_in_hours: expiresInHours,
    };
  }

  private async reserveBudget(input: {
    amountStroops: bigint;
    asset: string;
    recipientEmail: string;
    expiresInHours: number;
    approval?: {
      fingerprint: string;
      request: StoredPaymentRequest;
    };
  }): Promise<ReserveBudgetOutcome> {
    return this.stateStore.transaction<ReserveBudgetOutcome>(async (state) => {
      const now = this.now();
      pruneExpiredReservations(state, now);

      if (input.approval) {
        const existing = state.approvals.find(
          (record) => record.fingerprint === input.approval?.fingerprint,
        );
        if (!existing) {
          let approvalId = this.newApprovalId();
          if (state.approvals.some((record) => record.id === approvalId)) {
            approvalId = randomUUID();
          }
          const pending: ApprovalRecord = {
            id: approvalId,
            fingerprint: input.approval.fingerprint,
            request: { ...input.approval.request },
            status: "pending",
            createdAt: now,
          };
          state.approvals.push(pending);
          return { kind: "pending_approval", requestId: pending.id };
        }
        if (existing.status === "pending") {
          return { kind: "pending_approval", requestId: existing.id };
        }
        if (existing.expiresAt === undefined || existing.expiresAt <= now) {
          state.approvals = state.approvals.filter(
            (record) => record.id !== existing.id,
          );
          return { kind: "expired_approval", requestId: existing.id };
        }
        state.approvals = state.approvals.filter(
          (record) => record.id !== existing.id,
        );
      }

      const accounts = await this.client.listAllAccounts();
      const spent = this.spendByAsset(accounts);
      const reserved = new Map<string, bigint>();
      for (const record of state.reservations) {
        reserved.set(
          record.asset,
          (reserved.get(record.asset) ?? 0n) + BigInt(record.amountStroops),
        );
      }
      const decision = evaluatePolicy(this.policy, {
        amountStroops: input.amountStroops,
        asset: input.asset,
        recipientEmail: input.recipientEmail,
        expiresInHours: input.expiresInHours,
        spentTodayStroops: spent.get(input.asset) ?? 0n,
        reservedStroops: reserved.get(input.asset) ?? 0n,
      });
      if (
        !decision.allowed &&
        !(input.approval !== undefined && decision.code === "APPROVAL_REQUIRED")
      ) {
        throw new PolicyRefusalError(decision);
      }

      let reservationId = this.newReservationId();
      if (state.reservations.some((record) => record.id === reservationId)) {
        reservationId = randomUUID();
      }
      const reservation: ReservationRecord = {
        id: reservationId,
        asset: input.asset,
        amountStroops: input.amountStroops.toString(),
        createdAt: now,
        expiresAt: now + this.reservationTtlMs,
      };
      state.reservations.push(reservation);
      return { kind: "reserved", reservation };
    });
  }

  private async waitForPendingClaim(accountId: string): Promise<boolean> {
    const deadline = Date.now() + this.confirmTimeoutMs;
    for (;;) {
      let account: BridgeletAccount;
      try {
        account = await this.client.getAccount(accountId);
      } catch {
        return false;
      }
      if (account.status.trim().toLowerCase() === PENDING_CLAIM_STATUS) {
        return true;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await this.sleep(Math.min(this.confirmPollIntervalMs, remaining));
    }
  }

  private async releaseBudget(reservation: ReservationRecord): Promise<void> {
    await this.stateStore.transaction((state) => {
      state.reservations = state.reservations.filter(
        (record) => record.id !== reservation.id,
      );
    });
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
          "INVALID_RESPONSE",
          "Bridgelet SDK returned invalid spending history",
        );
      }
      spent.set(asset, (spent.get(asset) ?? 0n) + amount);
    }
    return spent;
  }
}
