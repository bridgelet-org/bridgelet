import { readFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { parsePolicy, Policy, PolicyError } from './policy.js';
import { resolveStateDir } from './state.js';

export type BridgeletNetwork = 'testnet' | 'mainnet';
export type DeliveryMode = 'email' | 'none';

export interface AgentConfig {
  sdkUrl: string;
  network: BridgeletNetwork;
  stellarSecret: string;
  policyFile: string;
  appUrl: string;
  deliveryMode: DeliveryMode;
  stateDir: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function requiredEnv(
  env: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = env[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ConfigError(`Missing required environment variable ${name}`);
  }
  return value.trim();
}

function validateUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a valid http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError(`${name} must use http or https`);
  }
  if (url.username || url.password) {
    throw new ConfigError(`${name} must not contain credentials`);
  }
  if (url.search || url.hash) {
    throw new ConfigError(`${name} must not contain a query string or fragment`);
  }
  return url.toString().replace(/\/+$/, '');
}

function parseNetwork(raw: string): BridgeletNetwork {
  switch (raw.toLowerCase()) {
    case 'testnet':
      return 'testnet';
    case 'mainnet':
    case 'public':
      return 'mainnet';
    default:
      throw new ConfigError(
        'BRIDGELET_NETWORK must be "testnet" or "mainnet"',
      );
  }
}

function parseDeliveryMode(raw: string | undefined): DeliveryMode {
  if (raw === undefined || raw.trim().length === 0) return 'email';
  switch (raw.trim().toLowerCase()) {
    case 'email':
      return 'email';
    case 'none':
      return 'none';
    default:
      throw new ConfigError(
        'AGENT_DELIVERY_MODE must be "email" or "none"',
      );
  }
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgentConfig {
  const sdkUrl = validateUrl(
    'BRIDGELET_SDK_URL',
    requiredEnv(env, 'BRIDGELET_SDK_URL'),
  );
  const network = parseNetwork(requiredEnv(env, 'BRIDGELET_NETWORK'));
  const stellarSecret = requiredEnv(env, 'AGENT_STELLAR_SECRET');
  const policyFile = requiredEnv(env, 'AGENT_POLICY_FILE');
  const appUrl = validateUrl('APP_URL', requiredEnv(env, 'APP_URL'));
  const deliveryMode = parseDeliveryMode(env['AGENT_DELIVERY_MODE']);
  const stateDir = resolveStateDir(env);

  try {
    Keypair.fromSecret(stellarSecret);
  } catch {
    throw new ConfigError(
      'AGENT_STELLAR_SECRET must be a valid Stellar secret key',
    );
  }

  return {
    sdkUrl,
    network,
    stellarSecret,
    policyFile,
    appUrl,
    deliveryMode,
    stateDir,
  };
}

export function loadPolicyFile(filePath: string): Policy {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch {
    throw new PolicyError(`Unable to read AGENT_POLICY_FILE at ${filePath}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new PolicyError('AGENT_POLICY_FILE must contain valid JSON');
  }

  return parsePolicy(parsed);
}
