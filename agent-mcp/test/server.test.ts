import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLog } from '../src/audit.js';
import { BridgeletApiError } from '../src/bridgelet-client.js';
import { Redactor, type RedactionAuditEvent } from '../src/redact.js';
import { createAgentServer } from '../src/server.js';
import { AgentService } from '../src/service.js';

const CANARY_SECRET = 'S_CANARY_SECRET_MUST_NEVER_LEAK_1234567890';
const CLAIM_URL =
  'https://app.test/claim/eyJhbGciOiJIUzI1NiJ9.eyJjbGFpbSI6MX0.signature';
const JWT =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZ2VudCJ9.signature';

const clients: Client[] = [];
const tempDirs: string[] = [];

async function connect(
  service: Record<string, unknown>,
  redactor: Redactor = new Redactor([CANARY_SECRET]),
) {
  const server = createAgentServer({
    service: service as unknown as AgentService,
    redactor,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'agent-mcp-test', version: '1.0.0' });
  clients.push(client);
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function toolText(result: {
  content: Array<{ type: string; text?: string }>;
}): string {
  return result.content
    .filter((item): item is { type: 'text'; text: string } => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
}

describe('MCP tool registration and validation', () => {
  it('registers the six agent tools', async () => {
    const client = await connect({
      createPayment: vi.fn(),
      getPaymentStatus: vi.fn(),
      listPayments: vi.fn(),
      getBudget: vi.fn(),
      resendClaimEmail: vi.fn(),
      listAudit: vi.fn(),
    });
    const result = await client.listTools();
    expect(result.tools.map((tool) => tool.name).sort()).toEqual([
      'create_payment',
      'get_budget',
      'get_payment_status',
      'list_audit',
      'list_payments',
      'resend_claim_email',
    ]);
    const create = result.tools.find((tool) => tool.name === 'create_payment');
    expect(create?.inputSchema).toMatchObject({
      additionalProperties: false,
      required: ['amount', 'asset', 'recipient_email'],
    });
    const resend = result.tools.find(
      (tool) => tool.name === 'resend_claim_email',
    );
    expect(resend?.inputSchema).toMatchObject({
      additionalProperties: false,
      required: ['accountId'],
    });
  });

  it('rejects unknown fields such as a caller-supplied fundingSource', async () => {
    const createPayment = vi.fn(async () => ({}));
    const client = await connect({
      createPayment,
      getPaymentStatus: vi.fn(),
      listPayments: vi.fn(),
      getBudget: vi.fn(),
    });

    const rejected = (await client.callTool({
      name: 'create_payment',
      arguments: {
        amount: '1',
        asset: 'XLM',
        recipient_email: 'recipient@example.com',
        fundingSource: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    expect(rejected.isError).toBe(true);
    expect(toolText(rejected)).toMatch(/validation|Invalid/i);
    expect(toolText(rejected)).toContain('fundingSource');
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('rejects policy and approval fields supplied through tool arguments', async () => {
    const createPayment = vi.fn(async () => ({}));
    const client = await connect({
      createPayment,
      getPaymentStatus: vi.fn(),
      listPayments: vi.fn(),
      getBudget: vi.fn(),
    });

    const rejected = (await client.callTool({
      name: 'create_payment',
      arguments: {
        amount: '1',
        asset: 'XLM',
        recipient_email: 'recipient@example.com',
        policy: { allowedRecipients: [] },
        allowedAssets: ['XLM'],
        allowedRecipients: [],
        maxPerPayment: { XLM: '1000000' },
        dailyBudget: { XLM: '1000000' },
        requireApprovalAbove: { XLM: '0' },
        approved: true,
        approvalId: 'forged-approval',
      },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    expect(rejected.isError).toBe(true);
    expect(toolText(rejected)).toMatch(
      /policy|allowedRecipients|Unrecognized|validation|Invalid/i,
    );
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('rejects malformed amounts, assets, emails, and list limits', async () => {
    const client = await connect({
      createPayment: vi.fn(),
      getPaymentStatus: vi.fn(),
      listPayments: vi.fn(),
      getBudget: vi.fn(),
    });

    const badPayment = (await client.callTool({
      name: 'create_payment',
      arguments: {
        amount: '1e3',
        asset: 'XLM',
        recipient_email: 'not-an-email',
      },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    expect(badPayment.isError).toBe(true);
    expect(toolText(badPayment)).toMatch(/validation|Invalid/i);

    const badLimit = (await client.callTool({
      name: 'list_payments',
      arguments: { limit: 1000 },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    expect(badLimit.isError).toBe(true);
    expect(toolText(badLimit)).toMatch(/validation|Invalid/i);
  });

  it('exposes list_audit with a bounded limit and delegates safely', async () => {
    const listAudit = vi.fn(async () => ({
      entries: [
        {
          time: '2026-12-23T12:00:00.000Z',
          tool: 'create_payment',
          decision: 'allowed',
          reasonCode: 'ALLOWED',
          recipientDomain: 'example.com',
        },
      ],
      total: 1,
      limit: 1,
    }));
    const client = await connect({
      createPayment: vi.fn(),
      getPaymentStatus: vi.fn(),
      listPayments: vi.fn(),
      getBudget: vi.fn(),
      resendClaimEmail: vi.fn(),
      listAudit,
    });

    const result = await client.callTool({
      name: 'list_audit',
      arguments: { limit: 1 },
    });
    const text = toolText(result as { content: Array<{ type: string; text?: string }> });
    expect(listAudit).toHaveBeenCalledWith({ limit: 1 });
    expect(JSON.parse(text)).toMatchObject({
      total: 1,
      limit: 1,
      entries: [{ decision: 'allowed', recipientDomain: 'example.com' }],
    });

    const invalid = (await client.callTool({
      name: 'list_audit',
      arguments: { limit: 101 },
    })) as { isError?: boolean };
    expect(invalid.isError).toBe(true);
  });

  it('audits protocol-level validation refusals as INVALID_INPUT', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-server-audit-'));
    tempDirs.push(dir);
    const audit = new AuditLog(dir);
    const client = await connect({
      createPayment: vi.fn(),
      getPaymentStatus: vi.fn(),
      listPayments: vi.fn(),
      getBudget: vi.fn(),
      resendClaimEmail: vi.fn(),
      listAudit: vi.fn(),
      getAuditLog: () => audit,
    });

    const result = (await client.callTool({
      name: 'create_payment',
      arguments: {
        amount: 'not-an-amount',
        asset: 'XLM',
        recipient_email: 'recipient@example.com',
      },
    })) as { isError?: boolean };
    expect(result.isError).toBe(true);
    expect(audit.list(10).entries).toEqual([
      expect.objectContaining({
        tool: 'create_payment',
        decision: 'refused',
        reasonCode: 'INVALID_INPUT',
      }),
    ]);
  });
});

describe('MCP output and error redaction', () => {
  it('redacts claim links, JWTs, and the configured secret from tool results and audits the hit', async () => {
    const auditEvents: RedactionAuditEvent[] = [];
    const client = await connect(
      {
        createPayment: vi.fn(async () => ({
          accountId: 'acc-1',
          status: 'PENDING_PAYMENT',
          amount: '1',
          asset: 'XLM',
          expiresAt: '2026-12-24T12:00:00.000Z',
          delivery: 'sent',
          claimUrl: CLAIM_URL,
          secret: CANARY_SECRET,
          token: JWT,
          leaked: `${CLAIM_URL} ${CANARY_SECRET} ${JWT}`,
        })),
        getPaymentStatus: vi.fn(),
        listPayments: vi.fn(),
        getBudget: vi.fn(),
        resendClaimEmail: vi.fn(),
      },
      new Redactor({
        secrets: [CANARY_SECRET],
        onAudit: (event) => auditEvents.push(event),
      }),
    );

    const result = await client.callTool({
      name: 'create_payment',
      arguments: {
        amount: '1',
        asset: 'XLM',
        recipient_email: 'recipient@example.com',
      },
    });
    const text = toolText(result as { content: Array<{ type: string; text?: string }> });
    expect(text).not.toContain(CLAIM_URL);
    expect(text).not.toContain(CANARY_SECRET);
    expect(text).not.toContain(JWT);
    expect(text).toContain('[redacted]');
    expect(text).toContain('acc-1');
    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      tool: 'create_payment',
      phase: 'result',
    });
    expect(auditEvents[0]!.hits).toBeGreaterThanOrEqual(4);
    expect(auditEvents[0]!.categories).toEqual(
      expect.arrayContaining([
        'sensitive_key',
        'claim_url',
        'secret',
        'jwt',
      ]),
    );
  });

  it('redacts the same sensitive values from tool errors and audits the hit', async () => {
    const auditEvents: RedactionAuditEvent[] = [];
    const client = await connect(
      {
        createPayment: vi.fn(async () => {
          throw new BridgeletApiError(
            500,
            `upstream leaked ${CANARY_SECRET} ${CLAIM_URL} ${JWT}`,
          );
        }),
        getPaymentStatus: vi.fn(),
        listPayments: vi.fn(),
        getBudget: vi.fn(),
        resendClaimEmail: vi.fn(),
      },
      new Redactor({
        secrets: [CANARY_SECRET],
        onAudit: (event) => auditEvents.push(event),
      }),
    );

    const result = await client.callTool({
      name: 'create_payment',
      arguments: {
        amount: '1',
        asset: 'XLM',
        recipient_email: 'recipient@example.com',
      },
    });
    const text = toolText(result as { content: Array<{ type: string; text?: string }> });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(text).not.toContain(CLAIM_URL);
    expect(text).not.toContain(CANARY_SECRET);
    expect(text).not.toContain(JWT);
    expect(text).toContain('[redacted]');
    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      tool: 'create_payment',
      phase: 'error',
      categories: expect.arrayContaining(['claim_url', 'secret', 'jwt']),
    });
  });

  it('filters and audits protocol-level validation errors before they reach the client', async () => {
    const auditEvents: RedactionAuditEvent[] = [];
    const client = await connect(
      {
        createPayment: vi.fn(),
        getPaymentStatus: vi.fn(),
        listPayments: vi.fn(),
        getBudget: vi.fn(),
        resendClaimEmail: vi.fn(),
      },
      new Redactor({
        secrets: [CANARY_SECRET],
        onAudit: (event) => auditEvents.push(event),
      }),
    );
    const args: Record<string, unknown> = {
      amount: '1',
      asset: 'XLM',
      recipient_email: 'recipient@example.com',
    };
    args[CLAIM_URL] = true;

    const result = await client.callTool({
      name: 'create_payment',
      arguments: args,
    });
    const text = toolText(result as { content: Array<{ type: string; text?: string }> });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(text).not.toContain(CLAIM_URL);
    expect(text).toContain('[redacted]');
    expect(auditEvents[0]).toMatchObject({
      tool: 'create_payment',
      phase: 'error',
      categories: expect.arrayContaining(['claim_url']),
    });
  });

  it('redacts resend results without returning either claim link and records an audit entry', async () => {
    const auditEvents: RedactionAuditEvent[] = [];
    const resendClaimEmail = vi.fn(async () => ({
      accountId: 'acc-1',
      delivery: 'sent',
      claimUrl: CLAIM_URL,
      leaked: JWT,
    }));
    const client = await connect(
      {
        createPayment: vi.fn(),
        getPaymentStatus: vi.fn(),
        listPayments: vi.fn(),
        getBudget: vi.fn(),
        resendClaimEmail,
      },
      new Redactor({
        secrets: [CANARY_SECRET],
        onAudit: (event) => auditEvents.push(event),
      }),
    );

    const result = await client.callTool({
      name: 'resend_claim_email',
      arguments: { accountId: 'acc-1' },
    });
    const text = toolText(result as { content: Array<{ type: string; text?: string }> });
    expect(resendClaimEmail).toHaveBeenCalledWith({ accountId: 'acc-1' });
    expect(text).not.toContain(CLAIM_URL);
    expect(text).not.toContain(JWT);
    expect(text).toContain('[redacted]');
    expect(auditEvents[0]).toMatchObject({
      tool: 'resend_claim_email',
      phase: 'result',
    });
  });
});
