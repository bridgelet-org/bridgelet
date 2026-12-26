import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseAsset } from './amount.js';
import type { RedactionAuditEvent } from './redact.js';

export const AUDIT_LOG_FILE_NAME = 'audit.log';

export type AuditDecision = 'allowed' | 'refused' | 'needs_approval' | 'redacted';

export interface AuditDecisionEvent {
  tool: string;
  decision: Exclude<AuditDecision, 'redacted'>;
  reasonCode: string;
  amount?: string;
  asset?: string;
  recipientDomain?: string;
  requestId?: string;
  accountId?: string;
}

export interface AuditLogList {
  entries: Record<string, unknown>[];
  total: number;
  limit: number;
}

export interface ApprovalAuditEvent {
  decision: Extract<AuditDecision, 'allowed' | 'refused'>;
  reasonCode: string;
  requestId?: string;
  amount?: string;
  asset?: string;
  recipientDomain?: string;
}

const TOOL_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const AMOUNT_PATTERN = /^\d+(?:\.\d{1,7})?$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function safeAmount(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length <= 40 &&
    AMOUNT_PATTERN.test(value)
    ? value
    : undefined;
}

function safeAsset(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return parseAsset(value).canonical;
  } catch {
    return undefined;
  }
}

function safeRecipientDomain(value: unknown): string | undefined {
  return typeof value === 'string' && DOMAIN_PATTERN.test(value)
    ? value
    : undefined;
}

function safeIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value)
    ? value
    : undefined;
}

function safeTool(value: unknown): string {
  return typeof value === 'string' && TOOL_PATTERN.test(value) ? value : 'mcp';
}

function safeReasonCode(value: unknown): string {
  return typeof value === 'string' && REASON_CODE_PATTERN.test(value)
    ? value
    : 'UNKNOWN';
}

export class AuditLog {
  private readonly stateDir: string;
  private readonly filePath: string;

  constructor(stateDir: string) {
    this.stateDir = resolve(stateDir);
    this.filePath = join(this.stateDir, AUDIT_LOG_FILE_NAME);
  }

  recordDecision(event: AuditDecisionEvent): void {
    const amount = safeAmount(event.amount);
    const asset = safeAsset(event.asset);
    const recipientDomain = safeRecipientDomain(event.recipientDomain);
    const requestId = safeIdentifier(event.requestId);
    const accountId = safeIdentifier(event.accountId);
    const time = new Date().toISOString();
    const entry = {
      time,
      timestamp: time,
      event: 'tool_call',
      tool: safeTool(event.tool),
      decision: event.decision,
      reasonCode: safeReasonCode(event.reasonCode),
      ...(amount !== undefined ? { amount } : {}),
      ...(asset !== undefined ? { asset } : {}),
      ...(recipientDomain !== undefined ? { recipientDomain } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(accountId !== undefined ? { accountId } : {}),
    };
    this.append(entry);
  }

  recordApproval(event: ApprovalAuditEvent): void {
    const amount = safeAmount(event.amount);
    const asset = safeAsset(event.asset);
    const recipientDomain = safeRecipientDomain(event.recipientDomain);
    const requestId = safeIdentifier(event.requestId);
    const time = new Date().toISOString();
    const entry = {
      time,
      timestamp: time,
      event: 'approval',
      decision: event.decision,
      reasonCode: safeReasonCode(event.reasonCode),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(amount !== undefined ? { amount } : {}),
      ...(asset !== undefined ? { asset } : {}),
      ...(recipientDomain !== undefined ? { recipientDomain } : {}),
    };
    this.append(entry);
  }

  recordRedaction(event: RedactionAuditEvent): void {
    const time = new Date().toISOString();
    const entry = {
      time,
      timestamp: time,
      event: 'redaction',
      decision: 'redacted' as const,
      reasonCode: 'REDACTION_APPLIED',
      ...(event.tool !== undefined ? { tool: safeTool(event.tool) } : {}),
      ...(event.phase !== undefined ? { phase: event.phase } : {}),
      hits: event.hits,
      categories: event.categories,
    };
    this.append(entry);
  }

  list(limit: number): AuditLogList {
    let content: string;
    try {
      content = readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { entries: [], total: 0, limit };
      }
      return { entries: [], total: 0, limit };
    }
    const entries: Record<string, unknown>[] = [];
    for (const line of content.split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          !Array.isArray(parsed)
        ) {
          entries.push(parsed as Record<string, unknown>);
        }
      } catch {
        // Ignore malformed lines; valid entries remain available.
      }
    }
    return {
      entries: entries.slice(-limit),
      total: entries.length,
      limit,
    };
  }

  private append(entry: Record<string, unknown>): void {
    try {
      mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      try {
        process.stderr.write('Agent audit log write failed\n');
      } catch {
        // Never fail a tool call because the audit log is unavailable.
      }
    }
  }
}
