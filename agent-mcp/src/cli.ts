#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { AuditLog } from './audit.js';
import { PauseSwitch } from './pause.js';
import {
  AgentStateStore,
  ApprovalRecord,
  DEFAULT_APPROVAL_TTL_MS,
  resolveStateDir,
  StateError,
} from './state.js';

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

export interface CliOptions {
  now?: () => number;
  io?: Partial<CliIo>;
}

const defaultIo: CliIo = {
  stdout: (line) => {
    process.stdout.write(`${line}\n`);
  },
  stderr: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

function readApprovalTtlMs(env: NodeJS.ProcessEnv): number {
  const raw = env['AGENT_APPROVAL_TTL_MS'];
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_APPROVAL_TTL_MS;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new StateError(
      'AGENT_APPROVAL_TTL_MS must be a positive integer number of milliseconds',
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new StateError(
      'AGENT_APPROVAL_TTL_MS must be a positive integer number of milliseconds',
    );
  }
  return value;
}

function approvalAuditDetails(
  record: ApprovalRecord,
): { amount?: string; asset?: string; recipientDomain?: string } {
  const email = record.request.recipientEmail;
  const at = email.lastIndexOf('@');
  const domain = at >= 0 ? email.slice(at + 1).trim().toLowerCase() : undefined;
  return {
    amount: record.request.amount,
    asset: record.request.asset,
    ...(domain ? { recipientDomain: domain } : {}),
  };
}

async function findApproval(
  store: AgentStateStore,
  requestId: string,
): Promise<ApprovalRecord | null> {
  try {
    return await store.transaction((state) => {
      const record = state.approvals.find((entry) => entry.id === requestId);
      return record
        ? { ...record, request: { ...record.request } }
        : null;
    });
  } catch {
    return null;
  }
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  options: CliOptions = {},
): Promise<number> {
  const stdout = options.io?.stdout ?? defaultIo.stdout;
  const stderr = options.io?.stderr ?? defaultIo.stderr;
  try {
    const [command, requestId, ...extra] = argv;
    const usage =
      'Usage: bridgelet-agent approve <request-id> | pause | resume';

    if (command === 'pause' || command === 'resume') {
      if (requestId !== undefined || extra.length > 0) {
        stderr(usage);
        return 1;
      }
      const stateDir = resolveStateDir(env);
      const pauseSwitch = new PauseSwitch(stateDir, env);
      if (command === 'pause') {
        pauseSwitch.pause();
        stdout('Agent paused. Payment tools are disabled until resumed.');
      } else {
        pauseSwitch.resume();
        if (pauseSwitch.isPaused()) {
          stdout(
            'Pause flag removed, but AGENT_PAUSED is still active in the environment.',
          );
        } else {
          stdout('Agent resumed. Payment tools are enabled.');
        }
      }
      return 0;
    }

    if (command !== 'approve' || !requestId || extra.length > 0) {
      stderr(usage);
      return 1;
    }

    const stateDir = resolveStateDir(env);
    const store = new AgentStateStore(stateDir);
    const auditLog = new AuditLog(stateDir);
    const now = options.now?.() ?? Date.now();
    let record: ApprovalRecord;
    try {
      const ttlMs = readApprovalTtlMs(env);
      record = await store.approveRequest(requestId, { now, ttlMs });
    } catch (error) {
      const existing = await findApproval(store, requestId);
      const expired =
        error instanceof StateError && /has expired/i.test(error.message);
      auditLog.recordApproval({
        decision: 'refused',
        reasonCode: expired ? 'APPROVAL_EXPIRED' : 'APPROVAL_REJECTED',
        requestId,
        ...(existing ? approvalAuditDetails(existing) : {}),
      });
      throw error;
    }
    auditLog.recordApproval({
      decision: 'allowed',
      reasonCode: 'APPROVAL_GRANTED',
      requestId: record.id,
      ...approvalAuditDetails(record),
    });
    stdout(
      `Approved payment request ${record.id}. Approval expires at ${new Date(
        record.expiresAt ?? 0,
      ).toISOString()}.`,
    );
    return 0;
  } catch (error) {
    stderr(error instanceof Error ? error.message : 'Unknown CLI error');
    return 1;
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  void runCli().then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
