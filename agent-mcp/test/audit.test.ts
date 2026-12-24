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
});
