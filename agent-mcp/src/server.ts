import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { parseAmountToStroops, parseAsset } from './amount.js';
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

export const listPaymentsInputSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const getBudgetInputSchema = z.object({}).strict();

export interface AgentServerOptions {
  service: AgentService;
  redactor: Redactor;
}

function successResult(
  redactor: Redactor,
  payload: Record<string, unknown>,
): CallToolResult {
  const safe = redactor.redactValue(payload);
  return {
    content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }],
  };
}

function errorResult(redactor: Redactor, error: unknown): CallToolResult {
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

  const safe = redactor.redactValue(payload);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }],
  };
}

export function createAgentServer(options: AgentServerOptions): McpServer {
  const { service, redactor } = options;
  const server = new McpServer({
    name: 'bridgelet-agent-mcp',
    version: '0.1.0',
  });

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
    async (args) => {
      try {
        return successResult(redactor, await service.createPayment(args));
      } catch (error) {
        return errorResult(redactor, error);
      }
    },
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
    async (args) => {
      try {
        return successResult(redactor, await service.getPaymentStatus(args));
      } catch (error) {
        return errorResult(redactor, error);
      }
    },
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
    async (args) => {
      try {
        return successResult(redactor, await service.listPayments(args));
      } catch (error) {
        return errorResult(redactor, error);
      }
    },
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
    async () => {
      try {
        return successResult(redactor, await service.getBudget());
      } catch (error) {
        return errorResult(redactor, error);
      }
    },
  );

  return server;
}
