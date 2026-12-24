import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_STATE_DIR_NAME = '.bridgelet-agent';
export const DEFAULT_RESERVATION_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

const STATE_FILE_NAME = 'state.json';
const LOCK_FILE_NAME = 'state.lock';
const LOCK_RETRY_MS = 15;
const LOCK_TIMEOUT_MS = 20_000;
const LOCK_STALE_MS = 60_000;

export class StateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateError';
  }
}

export interface StoredPaymentRequest {
  amount: string;
  asset: string;
  recipientEmail: string;
  expiresInHours: number;
  reason?: string;
}

export interface ReservationRecord {
  id: string;
  asset: string;
  amountStroops: string;
  createdAt: number;
  expiresAt: number;
}

export interface ApprovalRecord {
  id: string;
  fingerprint: string;
  request: StoredPaymentRequest;
  status: 'pending' | 'approved';
  createdAt: number;
  approvedAt?: number;
  expiresAt?: number;
}

export interface DeliveryRecipientRecord {
  accountId: string;
  recipientEmail: string;
  amount: string;
  assetCode: string;
  createdAt: number;
}

export interface RateLimitEventRecord {
  tool: string;
  at: number;
}

export interface AgentState {
  version: 1;
  reservations: ReservationRecord[];
  approvals: ApprovalRecord[];
  deliveryRecipients: DeliveryRecipientRecord[];
  rateLimitEvents: RateLimitEventRecord[];
}

export interface PaymentRequestFingerprintInput {
  walletAddress: string;
  amountStroops: bigint;
  asset: string;
  recipientEmail: string;
  expiresInHours: number;
}

export function emptyAgentState(): AgentState {
  return {
    version: 1,
    reservations: [],
    approvals: [],
    deliveryRecipients: [],
    rateLimitEvents: [],
  };
}

export function resolveStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['AGENT_STATE_DIR'];
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return resolve(configured.trim());
  }
  return join(homedir(), DEFAULT_STATE_DIR_NAME);
}

export function paymentRequestFingerprint(
  input: PaymentRequestFingerprintInput,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.walletAddress,
        input.amountStroops.toString(),
        input.asset,
        input.recipientEmail.trim().toLowerCase(),
        input.expiresInHours,
      ]),
    )
    .digest('hex');
}

export function pruneExpiredReservations(
  state: AgentState,
  now: number,
): void {
  state.reservations = state.reservations.filter(
    (reservation) => reservation.expiresAt > now,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = record[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new StateError(`Agent state is malformed: ${field} must be a string`);
  }
  return value;
}

function readFiniteNumber(
  record: Record<string, unknown>,
  field: string,
): number {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new StateError(`Agent state is malformed: ${field} must be a number`);
  }
  return value;
}

function parseStoredRequest(raw: unknown): StoredPaymentRequest {
  if (!isRecord(raw)) {
    throw new StateError('Agent state is malformed: request must be an object');
  }
  const amount = readString(raw, 'amount');
  const asset = readString(raw, 'asset');
  const recipientEmail = readString(raw, 'recipientEmail');
  const expiresInHours = readFiniteNumber(raw, 'expiresInHours');
  if (expiresInHours <= 0) {
    throw new StateError(
      'Agent state is malformed: expiresInHours must be positive',
    );
  }
  let reason: string | undefined;
  if (raw['reason'] !== undefined) {
    if (typeof raw['reason'] !== 'string') {
      throw new StateError(
        'Agent state is malformed: reason must be a string',
      );
    }
    reason = raw['reason'];
  }
  return {
    amount,
    asset,
    recipientEmail,
    expiresInHours,
    ...(reason !== undefined ? { reason } : {}),
  };
}

function parseReservation(raw: unknown): ReservationRecord {
  if (!isRecord(raw)) {
    throw new StateError(
      'Agent state is malformed: reservation must be an object',
    );
  }
  const amountStroops = readString(raw, 'amountStroops');
  if (
    !/^(?:0|[1-9]\d*)$/.test(amountStroops) ||
    BigInt(amountStroops) <= 0n
  ) {
    throw new StateError(
      'Agent state is malformed: reservation amountStroops must be a positive integer string',
    );
  }
  return {
    id: readString(raw, 'id'),
    asset: readString(raw, 'asset'),
    amountStroops,
    createdAt: readFiniteNumber(raw, 'createdAt'),
    expiresAt: readFiniteNumber(raw, 'expiresAt'),
  };
}

function parseApproval(raw: unknown): ApprovalRecord {
  if (!isRecord(raw)) {
    throw new StateError(
      'Agent state is malformed: approval must be an object',
    );
  }
  const status = raw['status'];
  if (status !== 'pending' && status !== 'approved') {
    throw new StateError(
      'Agent state is malformed: approval status must be pending or approved',
    );
  }
  const record: ApprovalRecord = {
    id: readString(raw, 'id'),
    fingerprint: readString(raw, 'fingerprint'),
    request: parseStoredRequest(raw['request']),
    status,
    createdAt: readFiniteNumber(raw, 'createdAt'),
  };
  if (status === 'approved') {
    record.approvedAt = readFiniteNumber(raw, 'approvedAt');
    record.expiresAt = readFiniteNumber(raw, 'expiresAt');
  }
  return record;
}

function parseDeliveryRecipient(raw: unknown): DeliveryRecipientRecord {
  if (!isRecord(raw)) {
    throw new StateError(
      'Agent state is malformed: delivery recipient must be an object',
    );
  }
  return {
    accountId: readString(raw, 'accountId'),
    recipientEmail: readString(raw, 'recipientEmail'),
    amount: readString(raw, 'amount'),
    assetCode: readString(raw, 'assetCode'),
    createdAt: readFiniteNumber(raw, 'createdAt'),
  };
}

function parseRateLimitEvent(raw: unknown): RateLimitEventRecord {
  if (!isRecord(raw)) {
    throw new StateError(
      'Agent state is malformed: rate limit event must be an object',
    );
  }
  return {
    tool: readString(raw, 'tool'),
    at: readFiniteNumber(raw, 'at'),
  };
}

function parseAgentState(raw: unknown): AgentState {
  if (
    !isRecord(raw) ||
    raw['version'] !== 1 ||
    !Array.isArray(raw['reservations']) ||
    !Array.isArray(raw['approvals'])
  ) {
    throw new StateError('Agent state file is malformed');
  }
  const rawRecipients = raw['deliveryRecipients'];
  if (rawRecipients !== undefined && !Array.isArray(rawRecipients)) {
    throw new StateError(
      'Agent state is malformed: deliveryRecipients must be an array',
    );
  }
  const rawRateLimitEvents = raw['rateLimitEvents'];
  if (rawRateLimitEvents !== undefined && !Array.isArray(rawRateLimitEvents)) {
    throw new StateError(
      'Agent state is malformed: rateLimitEvents must be an array',
    );
  }
  return {
    version: 1,
    reservations: raw['reservations'].map(parseReservation),
    approvals: raw['approvals'].map(parseApproval),
    deliveryRecipients:
      rawRecipients === undefined
        ? []
        : rawRecipients.map(parseDeliveryRecipient),
    rateLimitEvents:
      rawRateLimitEvents === undefined
        ? []
        : rawRateLimitEvents.map(parseRateLimitEvent),
  };
}

function cloneApproval(record: ApprovalRecord): ApprovalRecord {
  return { ...record, request: { ...record.request } };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

export class AgentStateStore {
  private readonly stateDir: string;
  private readonly stateFilePath: string;
  private readonly lockFilePath: string;

  constructor(stateDir: string) {
    if (typeof stateDir !== 'string' || stateDir.trim().length === 0) {
      throw new StateError('Agent state directory is required');
    }
    this.stateDir = resolve(stateDir);
    this.stateFilePath = join(this.stateDir, STATE_FILE_NAME);
    this.lockFilePath = join(this.stateDir, LOCK_FILE_NAME);
  }

  get directory(): string {
    return this.stateDir;
  }

  async transaction<T>(
    operation: (state: AgentState) => Promise<T> | T,
  ): Promise<T> {
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    await this.acquireLock();
    try {
      const state = await this.readState();
      const result = await operation(state);
      await this.writeState(state);
      return result;
    } finally {
      await rm(this.lockFilePath, { force: true });
    }
  }

  async getActiveReservations(
    now: number = Date.now(),
  ): Promise<ReservationRecord[]> {
    return this.transaction((state) => {
      pruneExpiredReservations(state, now);
      return state.reservations.map((reservation) => ({ ...reservation }));
    });
  }

  async rememberDeliveryRecipient(
    record: DeliveryRecipientRecord,
  ): Promise<void> {
    await this.transaction((state) => {
      state.deliveryRecipients = state.deliveryRecipients.filter(
        (entry) => entry.accountId !== record.accountId,
      );
      state.deliveryRecipients.push({ ...record });
    });
  }

  async getDeliveryRecipient(
    accountId: string,
  ): Promise<DeliveryRecipientRecord | null> {
    return this.transaction((state) => {
      const found = state.deliveryRecipients.find(
        (entry) => entry.accountId === accountId,
      );
      return found ? { ...found } : null;
    });
  }

  async consumeRateLimit(input: {
    tool: string;
    now: number;
    maxCalls: number;
    windowMs: number;
  }): Promise<boolean> {
    return this.transaction((state) => {
      const cutoff = input.now - input.windowMs;
      state.rateLimitEvents = state.rateLimitEvents.filter(
        (event) => event.at > cutoff,
      );
      const recentCalls = state.rateLimitEvents.filter(
        (event) => event.tool === input.tool,
      ).length;
      if (recentCalls >= input.maxCalls) return false;
      state.rateLimitEvents.push({ tool: input.tool, at: input.now });
      return true;
    });
  }

  async approveRequest(
    requestId: string,
    options: { now?: number; ttlMs?: number } = {},
  ): Promise<ApprovalRecord> {
    if (typeof requestId !== 'string' || requestId.trim().length === 0) {
      throw new StateError('Approval request id is required');
    }
    const now = options.now ?? Date.now();
    const ttlMs = options.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    if (!Number.isFinite(now)) {
      throw new StateError('Approval time must be a finite number');
    }
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new StateError(
        'Approval TTL must be a positive number of milliseconds',
      );
    }

    return this.transaction((state) => {
      const record = state.approvals.find((entry) => entry.id === requestId);
      if (!record) {
        throw new StateError(`Approval request ${requestId} was not found`);
      }
      if (record.status === 'approved') {
        if (record.expiresAt !== undefined && record.expiresAt <= now) {
          throw new StateError(`Approval request ${requestId} has expired`);
        }
        return cloneApproval(record);
      }
      record.status = 'approved';
      record.approvedAt = now;
      record.expiresAt = now + ttlMs;
      return cloneApproval(record);
    });
  }

  private async readState(): Promise<AgentState> {
    let content: string;
    try {
      content = await readFile(this.stateFilePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return emptyAgentState();
      }
      throw new StateError(
        `Unable to read agent state file at ${this.stateFilePath}`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new StateError(
        `Agent state file at ${this.stateFilePath} is not valid JSON`,
      );
    }
    return parseAgentState(parsed);
  }

  private async writeState(state: AgentState): Promise<void> {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    const tempPath = join(
      this.stateDir,
      `.state.${process.pid}.${randomUUID()}.tmp`,
    );
    await writeFile(tempPath, serialized, { encoding: 'utf8', mode: 0o600 });
    try {
      await rename(tempPath, this.stateFilePath);
    } catch (error) {
      await rm(tempPath, { force: true });
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
        await rm(this.stateFilePath, { force: true });
        await writeFile(this.stateFilePath, serialized, {
          encoding: 'utf8',
          mode: 0o600,
        });
        return;
      }
      throw new StateError(
        `Unable to write agent state file at ${this.stateFilePath}`,
      );
    }
  }

  private async acquireLock(): Promise<void> {
    const startedAt = Date.now();
    for (;;) {
      try {
        const handle = await open(this.lockFilePath, 'wx', 0o600);
        try {
          await handle.writeFile(`${process.pid}\n${Date.now()}\n`);
        } finally {
          await handle.close();
        }
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') {
          throw new StateError(
            `Unable to lock agent state directory ${this.stateDir}`,
          );
        }
        try {
          const info = await stat(this.lockFilePath);
          if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
            await rm(this.lockFilePath, { force: true });
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() - startedAt > LOCK_TIMEOUT_MS) {
          throw new StateError('Timed out waiting for the agent state lock');
        }
        await delay(LOCK_RETRY_MS);
      }
    }
  }
}
