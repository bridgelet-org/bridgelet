import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from '../src/index.js';

const spies: Array<{ mockRestore: () => void }> = [];
const tempDirs: string[] = [];
let previousExitCode: typeof process.exitCode;

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = previousExitCode;
});

describe('stdio startup', () => {
  it('logs a startup error without exposing the configured secret', async () => {
    const secret = Keypair.random().secret();
    previousExitCode = process.exitCode;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    spies.push(errorSpy);

    await run({
      BRIDGELET_SDK_URL: 'http://sdk.test',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: secret,
      AGENT_POLICY_FILE: join(tmpdir(), `${secret}.json`),
      APP_URL: 'http://app.test',
    });

    expect(errorSpy).toHaveBeenCalledOnce();
    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(secret);
    expect(logged).toContain('[redacted]');
    expect(process.exitCode).toBe(1);
  });

  it('explains a malformed policy and exits without starting the server', async () => {
    const secret = Keypair.random().secret();
    const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-index-'));
    tempDirs.push(dir);
    const policyFile = join(dir, 'policy.json');
    writeFileSync(policyFile, '{not valid json', 'utf8');
    previousExitCode = process.exitCode;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    spies.push(errorSpy);

    await run({
      BRIDGELET_SDK_URL: 'http://sdk.test',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: secret,
      AGENT_POLICY_FILE: policyFile,
      APP_URL: 'http://app.test',
    });

    expect(errorSpy).toHaveBeenCalledOnce();
    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('AGENT_POLICY_FILE must contain valid JSON');
    expect(logged).not.toContain(secret);
    expect(process.exitCode).toBe(1);
  });

  it('never prints an invalid secret value to stderr', async () => {
    const canary = 'S_CANARY_SECRET_MUST_NOT_BE_LOGGED_1234567890';
    previousExitCode = process.exitCode;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    spies.push(errorSpy);

    await run({
      BRIDGELET_SDK_URL: 'http://sdk.test',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: canary,
      AGENT_POLICY_FILE: 'unused.json',
      APP_URL: 'http://app.test',
    });

    expect(errorSpy).toHaveBeenCalledOnce();
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain(canary);
    expect(process.exitCode).toBe(1);
  });
});
