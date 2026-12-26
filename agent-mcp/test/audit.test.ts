import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AUDIT_LOG_FILE_NAME, AuditLog } from '../src/audit.js';
import { Redactor, type RedactionAuditEvent } from '../src/redact.js';

const CANARY_SECRET = 'S_CANARY_SECRET_MUST_NEVER_LEAK_1234567890';
const CLAIM_URL = 'https://app.test/claim/eyJhbGciOiJIUzI1NiJ9.eyJjbGFpbSI6MX0.sig';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZ2VudCJ9.signature';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('redaction audit log', () => {
  it('writes safe Ndjson audit entries when filters hit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-audit-'));
    tempDirs.push(dir);
    const audit = new AuditLog(dir);
    const redactor = new Redactor({
      secrets: [CANARY_SECRET],
      onAudit: (event) => audit.recordRedaction(event),
    });

    const safe = redactor.redactValue(
      {
        accountId: 'acc-1',
        claimUrl: CLAIM_URL,
        leaked: `${CLAIM_URL} ${CANARY_SECRET} ${JWT}`,
      },
      { tool: 'create_payment', phase: 'result' },
    );

    expect(JSON.stringify(safe)).not.toContain(CLAIM_URL);
    expect(JSON.stringify(safe)).not.toContain(CANARY_SECRET);
    expect(JSON.stringify(safe)).not.toContain(JWT);

    const log = readFileSync(join(dir, AUDIT_LOG_FILE_NAME), 'utf8');
    expect(log).not.toContain(CLAIM_URL);
    expect(log).not.toContain(CANARY_SECRET);
    expect(log).not.toContain(JWT);
    const entries = log
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'redaction',
      tool: 'create_payment',
      phase: 'result',
    });
    expect(entries[0]!.categories).toEqual(
      expect.arrayContaining([
        'claim_url',
        'secret',
        'jwt',
        'sensitive_key',
      ]),
    );
  });

  it('does not write an audit entry when nothing is redacted', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-audit-'));
    tempDirs.push(dir);
    const events: RedactionAuditEvent[] = [];
    const redactor = new Redactor({
      secrets: [CANARY_SECRET],
      onAudit: (event) => events.push(event),
    });

    expect(
      redactor.redactValue(
        { accountId: 'acc-1', delivery: 'sent' },
        { tool: 'create_payment', phase: 'result' },
      ),
    ).toEqual({ accountId: 'acc-1', delivery: 'sent' });
    expect(events).toEqual([]);
  });

  it('redacts full claim URLs including query strings and retains no token fragment', () => {
    const redactor = new Redactor([CANARY_SECRET]);
    const url = 'https://app.test/claim/abcDEF123?token=secret#frag';
    const safe = redactor.redactText(`link=${url} and ${JWT}`);
    expect(safe).toBe('link=[redacted] and [redacted]');
  });

  it('records sanitized approval entries with only safe audit fields', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-audit-'));
    tempDirs.push(dir);
    const audit = new AuditLog(dir);
    audit.recordApproval({
      decision: 'allowed',
      reasonCode: 'APPROVAL_GRANTED',
      requestId: 'req-approval',
      amount: '4',
      asset: 'XLM',
      recipientDomain: 'example.com',
    });
    audit.recordApproval({
      decision: 'refused',
      reasonCode: 'NOT VALID',
      requestId: 'bad id with spaces',
      amount: CANARY_SECRET,
      asset: CLAIM_URL,
      recipientDomain: 'recipient@example.com',
    });

    const entries = audit.list(100).entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      event: 'approval',
      decision: 'allowed',
      reasonCode: 'APPROVAL_GRANTED',
      requestId: 'req-approval',
      amount: '4',
      asset: 'XLM',
      recipientDomain: 'example.com',
    });
    expect(entries[0]).not.toHaveProperty('tool');
    expect(entries[0]).not.toHaveProperty('accountId');
    expect(entries[1]).toMatchObject({
      event: 'approval',
      decision: 'refused',
      reasonCode: 'UNKNOWN',
    });
    expect(entries[1]).not.toHaveProperty('requestId');
    expect(entries[1]).not.toHaveProperty('amount');
    expect(entries[1]).not.toHaveProperty('asset');
    expect(entries[1]).not.toHaveProperty('recipientDomain');
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain(CANARY_SECRET);
    expect(serialized).not.toContain(CLAIM_URL);
    expect(serialized).not.toContain('recipient@example.com');
  });

  it('records sanitized decision entries and lists the newest requested limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-audit-'));
    tempDirs.push(dir);
    const audit = new AuditLog(dir);
    audit.recordDecision({
      tool: 'create_payment',
      decision: 'refused',
      reasonCode: 'PER_PAYMENT_LIMIT',
      amount: '6',
      asset: 'XLM',
      recipientDomain: 'example.com',
      requestId: 'req-123',
      accountId: 'acc-123',
    });
    audit.recordDecision({
      tool: 'create_payment',
      decision: 'allowed',
      reasonCode: 'ALLOWED',
      amount: CANARY_SECRET,
      asset: `XLM ${CLAIM_URL}`,
      recipientDomain: 'full@example.com',
      requestId: 'bad id with spaces',
    });
    audit.recordRedaction({
      tool: 'create_payment',
      phase: 'result',
      hits: 1,
      categories: ['claim_url'],
    });

    const all = audit.list(100);
    expect(all.total).toBe(3);
    expect(all.entries[0]).toMatchObject({
      tool: 'create_payment',
      decision: 'refused',
      reasonCode: 'PER_PAYMENT_LIMIT',
      amount: '6',
      asset: 'XLM',
      recipientDomain: 'example.com',
      requestId: 'req-123',
      accountId: 'acc-123',
    });
    expect(all.entries[1]).toMatchObject({
      tool: 'create_payment',
      decision: 'allowed',
      reasonCode: 'ALLOWED',
    });
    expect(all.entries[1]).not.toHaveProperty('amount');
    expect(all.entries[1]).not.toHaveProperty('asset');
    expect(all.entries[1]).not.toHaveProperty('recipientDomain');
    expect(all.entries[1]).not.toHaveProperty('requestId');
    expect(all.entries[2]).toMatchObject({
      event: 'redaction',
      decision: 'redacted',
      reasonCode: 'REDACTION_APPLIED',
    });
    expect(audit.list(1).entries).toHaveLength(1);

    const serialized = JSON.stringify(all.entries);
    expect(serialized).not.toContain(CANARY_SECRET);
    expect(serialized).not.toContain(CLAIM_URL);
    expect(serialized).not.toContain('full@example.com');
    expect(serialized).not.toContain('bad id with spaces');
  });
});
