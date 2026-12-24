import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, loadPolicyFile } from '../src/config.js';
import { PolicyError } from '../src/policy.js';
import { jsonResponse } from './helpers.js';

const tempDirs: string[] = [];

function tempPolicy(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-mcp-'));
  tempDirs.push(dir);
  const file = join(dir, 'policy.json');
  writeFileSync(file, content, 'utf8');
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('loadConfig', () => {
  it('loads and normalizes required environment configuration', () => {
    const secret = Keypair.random().secret();
    const config = loadConfig({
      BRIDGELET_SDK_URL: 'https://sdk.example.com/',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: secret,
      AGENT_POLICY_FILE: 'policy.json',
      APP_URL: 'https://app.example.com/',
    });

    expect(config).toEqual({
      sdkUrl: 'https://sdk.example.com',
      network: 'testnet',
      stellarSecret: secret,
      policyFile: 'policy.json',
      appUrl: 'https://app.example.com',
      deliveryMode: 'email',
      stateDir: join(homedir(), '.bridgelet-agent'),
    });
  });

  it('supports the none delivery mode for dry runs', () => {
    const secret = Keypair.random().secret();
    const config = loadConfig({
      BRIDGELET_SDK_URL: 'https://sdk.example.com',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: secret,
      AGENT_POLICY_FILE: 'policy.json',
      APP_URL: 'https://app.example.com',
      AGENT_DELIVERY_MODE: 'none',
    });

    expect(config.deliveryMode).toBe('none');
  });

  it('rejects an unsupported delivery mode', () => {
    const secret = Keypair.random().secret();
    expect(() =>
      loadConfig({
        BRIDGELET_SDK_URL: 'https://sdk.example.com',
        BRIDGELET_NETWORK: 'testnet',
        AGENT_STELLAR_SECRET: secret,
        AGENT_POLICY_FILE: 'policy.json',
        APP_URL: 'https://app.example.com',
        AGENT_DELIVERY_MODE: 'sms',
      }),
    ).toThrow(/AGENT_DELIVERY_MODE/);
  });

  it('uses AGENT_STATE_DIR when provided', () => {
    const secret = Keypair.random().secret();
    const stateDir = mkdtempSync(join(tmpdir(), 'agent-mcp-config-state-'));
    tempDirs.push(stateDir);
    const config = loadConfig({
      BRIDGELET_SDK_URL: 'https://sdk.example.com',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: secret,
      AGENT_POLICY_FILE: 'policy.json',
      APP_URL: 'https://app.example.com',
      AGENT_STATE_DIR: stateDir,
    });

    expect(config.stateDir).toBe(stateDir);
  });

  it.each([
    'BRIDGELET_SDK_URL',
    'BRIDGELET_NETWORK',
    'AGENT_STELLAR_SECRET',
    'AGENT_POLICY_FILE',
    'APP_URL',
  ])('fails when %s is missing', (name) => {
    const secret = Keypair.random().secret();
    const env: NodeJS.ProcessEnv = {
      BRIDGELET_SDK_URL: 'http://sdk.test',
      BRIDGELET_NETWORK: 'testnet',
      AGENT_STELLAR_SECRET: secret,
      AGENT_POLICY_FILE: 'policy.json',
      APP_URL: 'http://app.test',
    };
    delete env[name];
    expect(() => loadConfig(env)).toThrow(ConfigError);
  });

  it('never includes the secret in validation errors', () => {
    const canary = Keypair.random().secret();
    expect(() =>
      loadConfig({
        BRIDGELET_SDK_URL: 'http://sdk.test',
        BRIDGELET_NETWORK: 'testnet',
        AGENT_STELLAR_SECRET: canary,
        AGENT_POLICY_FILE: 'policy.json',
        APP_URL: 'ftp://app.test',
      }),
    ).toThrow(ConfigError);
    try {
      loadConfig({
        BRIDGELET_SDK_URL: 'not a url',
        BRIDGELET_NETWORK: 'testnet',
        AGENT_STELLAR_SECRET: canary,
        AGENT_POLICY_FILE: 'policy.json',
        APP_URL: 'http://app.test',
      });
    } catch (error) {
      expect(String(error)).not.toContain(canary);
    }
  });

  it('rejects an invalid secret without echoing it', () => {
    const canary = 'S_CANARY_NOT_A_STELLAR_SECRET';
    try {
      loadConfig({
        BRIDGELET_SDK_URL: 'http://sdk.test',
        BRIDGELET_NETWORK: 'testnet',
        AGENT_STELLAR_SECRET: canary,
        AGENT_POLICY_FILE: 'policy.json',
        APP_URL: 'http://app.test',
      });
      throw new Error('expected loadConfig to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect(String(error)).not.toContain(canary);
    }
  });
});

describe('loadPolicyFile', () => {
  it('loads a valid policy file', () => {
    const file = tempPolicy(
      JSON.stringify({
        allowedAssets: ['XLM'],
        maxPerPayment: { XLM: '5' },
        dailyBudget: { XLM: '10' },
        maxExpiryHours: 24,
        allowedRecipients: ['recipient@example.com'],
      }),
    );
    const policy = loadPolicyFile(file);
    expect([...policy.assets.keys()]).toEqual(['XLM']);
    expect(policy.maxExpiryHours).toBe(24);
  });

  it('refuses missing, invalid JSON, and invalid policy files', () => {
    expect(() => loadPolicyFile('does-not-exist.json')).toThrow(PolicyError);
    expect(() => loadPolicyFile(tempPolicy('{not json'))).toThrow(PolicyError);
    expect(() => loadPolicyFile(tempPolicy('{}'))).toThrow(PolicyError);
  });
});

describe('stub response helper', () => {
  it('builds JSON responses', async () => {
    const response = jsonResponse({ ok: true }, 201);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
  });
});
