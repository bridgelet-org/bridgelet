import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../src/audit.js';
import { runCli } from '../src/cli.js';
import { PauseSwitch } from '../src/pause.js';
import {
  AgentStateStore,
  ApprovalRecord,
  DEFAULT_APPROVAL_TTL_MS,
} from '../src/state.js';

const tempDirs: string[] = [];
const BASE_NOW = Date.parse('2026-12-23T12:00:00.000Z');

function tempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-cli-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createPending(stateDir: string, id: string): Promise<void> {
  const store = new AgentStateStore(stateDir);
  await store.transaction((state) => {
    state.approvals.push({
      id,
      fingerprint: `fingerprint-${id}`,
      request: {
        amount: '4',
        asset: 'XLM',
        recipientEmail: 'recipient@example.com',
        expiresInHours: 24,
        reason: 'invoice 42',
      },
      status: 'pending',
      createdAt: BASE_NOW,
    });
  });
}

async function readApprovals(stateDir: string): Promise<ApprovalRecord[]> {
  const store = new AgentStateStore(stateDir);
  return store.transaction((state) =>
    state.approvals.map((record) => ({
      ...record,
      request: { ...record.request },
    })),
  );
}

async function invoke(
  argv: string[],
  env: NodeJS.ProcessEnv,
  now = BASE_NOW,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, env, {
    now: () => now,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  });
  return {
    code,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
  };
}

describe('bridgelet-agent CLI', () => {
  it('approves a pending request using AGENT_STATE_DIR and default TTL', async () => {
    const stateDir = tempStateDir();
    await createPending(stateDir, 'req-default');

    const result = await invoke(['approve', 'req-default'], {
      AGENT_STATE_DIR: stateDir,
    });

    expect(result).toEqual({
      code: 0,
      stdout: expect.stringContaining('req-default'),
      stderr: '',
    });
    const [record] = await readApprovals(stateDir);
    expect(record).toMatchObject({
      id: 'req-default',
      status: 'approved',
      approvedAt: BASE_NOW,
      expiresAt: BASE_NOW + DEFAULT_APPROVAL_TTL_MS,
    });
  });

  it('honors AGENT_APPROVAL_TTL_MS', async () => {
    const stateDir = tempStateDir();
    await createPending(stateDir, 'req-custom');

    const result = await invoke(['approve', 'req-custom'], {
      AGENT_STATE_DIR: stateDir,
      AGENT_APPROVAL_TTL_MS: '2500',
    });

    expect(result.code).toBe(0);
    const [record] = await readApprovals(stateDir);
    expect(record).toMatchObject({
      status: 'approved',
      approvedAt: BASE_NOW,
      expiresAt: BASE_NOW + 2500,
    });
  });

  it('prints usage for missing or extra arguments', async () => {
    const stateDir = tempStateDir();
    const missing = await invoke(['approve'], { AGENT_STATE_DIR: stateDir });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('Usage: bridgelet-agent approve');

    const extra = await invoke(['approve', 'one', 'two'], {
      AGENT_STATE_DIR: stateDir,
    });
    expect(extra.code).toBe(1);
    expect(extra.stderr).toContain('Usage: bridgelet-agent approve');
  });

  it('returns an error for unknown request ids', async () => {
    const stateDir = tempStateDir();
    const result = await invoke(['approve', 'missing-id'], {
      AGENT_STATE_DIR: stateDir,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('missing-id');
    expect(result.stderr).toContain('not found');
  });

  it('rejects invalid approval TTL and expired approvals', async () => {
    const stateDir = tempStateDir();
    await createPending(stateDir, 'req-expiring');

    const invalidTtl = await invoke(['approve', 'req-expiring'], {
      AGENT_STATE_DIR: stateDir,
      AGENT_APPROVAL_TTL_MS: '0',
    });
    expect(invalidTtl.code).toBe(1);
    expect(invalidTtl.stderr).toContain('AGENT_APPROVAL_TTL_MS');
    expect((await readApprovals(stateDir))[0]?.status).toBe('pending');

    const approved = await invoke(
      ['approve', 'req-expiring'],
      { AGENT_STATE_DIR: stateDir, AGENT_APPROVAL_TTL_MS: '1000' },
      BASE_NOW,
    );
    expect(approved.code).toBe(0);
    const again = await invoke(
      ['approve', 'req-expiring'],
      { AGENT_STATE_DIR: stateDir },
      BASE_NOW + 1001,
    );
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('expired');
  });

  it('records one safe approval audit entry when approval succeeds', async () => {
    const stateDir = tempStateDir();
    await createPending(stateDir, 'req-audit');

    const result = await invoke(['approve', 'req-audit'], {
      AGENT_STATE_DIR: stateDir,
    });
    expect(result.code).toBe(0);

    const entries = new AuditLog(stateDir).list(100).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'approval',
      decision: 'allowed',
      reasonCode: 'APPROVAL_GRANTED',
      requestId: 'req-audit',
      amount: '4',
      asset: 'XLM',
      recipientDomain: 'example.com',
    });
    expect(entries[0]).not.toHaveProperty('accountId');
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain('recipient@example.com');
    expect(serialized).not.toContain('invoice 42');
  });

  it('records a refused approval audit entry for unknown request ids', async () => {
    const stateDir = tempStateDir();
    const result = await invoke(['approve', 'missing-id'], {
      AGENT_STATE_DIR: stateDir,
    });
    expect(result.code).toBe(1);

    const entries = new AuditLog(stateDir).list(100).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'approval',
      decision: 'refused',
      reasonCode: 'APPROVAL_REJECTED',
      requestId: 'missing-id',
    });
    expect(entries[0]).not.toHaveProperty('amount');
    expect(entries[0]).not.toHaveProperty('asset');
    expect(entries[0]).not.toHaveProperty('recipientDomain');
  });

  it('records an expired approval audit entry', async () => {
    const stateDir = tempStateDir();
    await createPending(stateDir, 'req-late');
    const approved = await invoke(
      ['approve', 'req-late'],
      { AGENT_STATE_DIR: stateDir, AGENT_APPROVAL_TTL_MS: '1000' },
      BASE_NOW,
    );
    expect(approved.code).toBe(0);

    const expired = await invoke(
      ['approve', 'req-late'],
      { AGENT_STATE_DIR: stateDir },
      BASE_NOW + 1001,
    );
    expect(expired.code).toBe(1);

    const entries = new AuditLog(stateDir).list(100).entries;
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      event: 'approval',
      decision: 'refused',
      reasonCode: 'APPROVAL_EXPIRED',
      requestId: 'req-late',
      amount: '4',
      asset: 'XLM',
      recipientDomain: 'example.com',
    });
    expect(JSON.stringify(entries)).not.toContain('recipient@example.com');
  });

  it('pauses and resumes with a persistent state-directory flag', async () => {
    const stateDir = tempStateDir();
    const pause = await invoke(['pause'], { AGENT_STATE_DIR: stateDir });
    expect(pause.code).toBe(0);
    expect(pause.stdout).toContain('paused');
    expect(new PauseSwitch(stateDir, {}).isPaused()).toBe(true);

    const stillPaused = await invoke(['pause'], {
      AGENT_STATE_DIR: stateDir,
    });
    expect(stillPaused.code).toBe(0);

    const resume = await invoke(['resume'], { AGENT_STATE_DIR: stateDir });
    expect(resume.code).toBe(0);
    expect(resume.stdout).toContain('resumed');
    expect(new PauseSwitch(stateDir, {}).isPaused()).toBe(false);

    const missing = await invoke(['resume'], { AGENT_STATE_DIR: stateDir });
    expect(missing.code).toBe(0);
  });

  it('honors AGENT_PAUSED and rejects extra pause arguments', async () => {
    const stateDir = tempStateDir();
    const envPaused = new PauseSwitch(stateDir, { AGENT_PAUSED: 'true' });
    expect(envPaused.isPaused()).toBe(true);

    await invoke(['pause'], { AGENT_STATE_DIR: stateDir });
    const resume = await invoke(['resume'], {
      AGENT_STATE_DIR: stateDir,
      AGENT_PAUSED: 'true',
    });
    expect(resume.code).toBe(0);
    expect(resume.stdout).toContain('AGENT_PAUSED');
    expect(new PauseSwitch(stateDir, {}).isPaused()).toBe(false);

    const extra = await invoke(['pause', 'unexpected'], {
      AGENT_STATE_DIR: stateDir,
    });
    expect(extra.code).toBe(1);
    expect(extra.stderr).toContain('Usage: bridgelet-agent approve');
    expect(new PauseSwitch(stateDir, {}).isPaused()).toBe(false);
  });
});
