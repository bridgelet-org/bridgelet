#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import {
  AgentStateStore,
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

export async function runCli(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  options: CliOptions = {},
): Promise<number> {
  const stdout = options.io?.stdout ?? defaultIo.stdout;
  const stderr = options.io?.stderr ?? defaultIo.stderr;
  try {
    const [command, requestId, ...extra] = argv;
    if (command !== 'approve' || !requestId || extra.length > 0) {
      stderr('Usage: bridgelet-agent approve <request-id>');
      return 1;
    }

    const ttlMs = readApprovalTtlMs(env);
    const store = new AgentStateStore(resolveStateDir(env));
    const now = options.now?.() ?? Date.now();
    const record = await store.approveRequest(requestId, { now, ttlMs });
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
