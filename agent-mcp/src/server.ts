import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { parseAmountToStroops, parseAsset } from './amount.js';
import type { AuditLog } from './audit.js';
import { BridgeletApiError } from './bridgelet-client.js';
import { Redactor } from './redact.js';
import {
  AgentService,
  PaymentStepError,
  PolicyRefusalError,
  ToolError,
} from './service.js';
import { StellarPaymentError } from './stellar.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const amountSchema = z
  .string()
  .refine((value) => {
    try {
      parseAmountToStroops(value);
      return true;
    } catch {
      return false;
    }
  }, 'Amount must be a positive decimal string with at most 7 decimal places');

const assetSchema = z.string().refine((value) => {
  try {
    parseAsset(value);
    return true;
  } catch {
    return false;
  }
}, 'Asset must be "XLM", "native", or "CODE:ISSUER"');

export const createPaymentInputSchema = z
  .object({
    amount: amountSchema,
    asset: assetSchema,
    recipient_email: z.string().max(254).regex(EMAIL_PATTERN, 'Invalid email'),
    reason: z.string().max(500).optional(),
    expires_in_hours: z.number().finite().min(1).max(720).optional(),
  })
  .strict();

export const getPaymentStatusInputSchema = z
  .object({
    accountId: z
      .string()
      .min(1)
      .max(128)
      .regex(ACCOUNT_ID_PATTERN, 'Invalid accountId'),
  })
  .strict();

export const resendClaimEmailInputSchema = z
  .object({
    accountId: z
      .string()
      .min(1)
      .max(128)
      .regex(ACCOUNT_ID_PATTERN, 'Invalid accountId'),
  })
  .strict();

export const listPaymentsInputSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const getBudgetInputSchema = z.object({}).strict();

export const listAuditInputSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export interface AgentServerOptions {
  service: AgentService;
  redactor: Redactor;
  auditLog?: AuditLog;
}

function successResult(
  redactor: Redactor,
  payload: Record<string, unknown>,
  tool: string,
): CallToolResult {
  const safe = redactor.redactValue(payload, { tool, phase: 'result' });
  return {
    content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }],
  };
}

function errorResult(
  redactor: Redactor,
  error: unknown,
  tool: string,
): CallToolResult {
  let payload: Record<string, unknown>;

  if (error instanceof PaymentStepError) {
    payload = {
      error: error.message,
      code: error.code,
      ...error.summary,
    };
  } else if (error instanceof PolicyRefusalError) {
    payload = {
      error: error.message,
      code: error.code,
      allowed: false,
    };
  } else if (error instanceof ToolError) {
    payload = { error: error.message, code: error.code };
  } else if (error instanceof BridgeletApiError) {
    payload = { error: error.message, code: 'SDK_ERROR', status: error.status };
  } else if (error instanceof StellarPaymentError) {
    payload = { error: error.message, code: 'PAYMENT_FAILED' };
  } else {
    payload = { error: 'Unexpected tool failure', code: 'INTERNAL_ERROR' };
  }

  const safe = redactor.redactValue(payload, { tool, phase: 'error' });
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }],
  };
}

async function invokeTool(
  tool: string,
  redactor: Redactor,
  operation: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  try {
    return successResult(redactor, await operation(), tool);
  } catch (error) {
    return errorResult(redactor, error, tool);
  }
}

function toolNameFromError(message: string): string {
  const match = /for tool ([A-Za-z0-9_-]+)/.exec(message);
  return match?.[1] ?? 'mcp';
}

function filterProtocolErrors(
  server: McpServer,
  redactor: Redactor,
  auditLog?: AuditLog,
): void {
  const internal = server as unknown as {
    createToolError: (message: string) => CallToolResult;
  };
  const originalCreateToolError = internal.createToolError.bind(server);
  internal.createToolError = (message: string) => {
    auditLog?.recordDecision({
      tool: toolNameFromError(message),
      decision: 'refused',
      reasonCode: 'INVALID_INPUT',
    });
    return originalCreateToolError(
      redactor.redactText(message, {
        tool: toolNameFromError(message),
        phase: 'error',
      }),
    );
  };
}

export function createAgentServer(options: AgentServerOptions): McpServer {
  const { service, redactor } = options;
  const auditLog =
    options.auditLog ??
    (typeof service.getAuditLog === 'function'
      ? service.getAuditLog()
      : undefined);
  const server = new McpServer({
    name: 'bridgelet-agent-mcp',
    version: '0.1.0',
  });
  filterProtocolErrors(server, redactor, auditLog);

  server.registerTool(
    'create_payment',
    {
      title: 'Create and fund a Bridgelet payment',
      description:
        'Create an ephemeral Bridgelet claim account, pay it from the configured agent wallet, and email the claim link to the recipient. Returns a redacted summary and never returns the claim link. If human approval is required, moves no money and returns a pending request ID instead.',
      inputSchema: createPaymentInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) =>
      invokeTool('create_payment', redactor, () => service.createPayment(args)),
  );

  server.registerTool(
    'get_payment_status',
    {
      title: 'Get Bridgelet payment status',
      description: 'Return the status and amount details for one payment.',
      inputSchema: getPaymentStatusInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) =>
      invokeTool('get_payment_status', redactor, () =>
        service.getPaymentStatus(args),
      ),
  );

  server.registerTool(
    'list_payments',
    {
      title: 'List Bridgelet payments',
      description: 'List payments sent by the configured agent wallet.',
      inputSchema: listPaymentsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) =>
      invokeTool('list_payments', redactor, () => service.listPayments(args)),
  );

  server.registerTool(
    'get_budget',
    {
      title: 'Get agent spending budget',
      description:
        'Return remaining rolling 24-hour budgets and per-payment caps from the configured policy.',
      inputSchema: getBudgetInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => invokeTool('get_budget', redactor, () => service.getBudget()),
  );

  server.registerTool(
    'resend_claim_email',
    {
      title: 'Resend a payment claim email',
      description:
        'Rotate the claim link for one payment, email the new link server-side to the recorded allowlisted recipient, and never return the link.',
      inputSchema: resendClaimEmailInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) =>
      invokeTool('resend_claim_email', redactor, () =>
        service.resendClaimEmail(args),
      ),
  );

  server.registerTool(
    'list_audit',
    {
      title: 'List agent safety audit entries',
      description:
        'Return recent append-only safety audit entries for tool decisions and redaction events. Entries never contain secrets, claim links, or full email addresses.',
      inputSchema: listAuditInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      invokeTool('list_audit', redactor, () => service.listAudit(args)),
  );

  return server;
}
