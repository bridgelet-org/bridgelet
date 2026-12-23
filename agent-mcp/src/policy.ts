import { parseAmountToStroops, parseAsset } from './amount.js';

export interface AssetLimits {
  perPaymentCap: bigint;
  dailyBudget: bigint;
}

export type RecipientRule =
  | { kind: 'email'; value: string }
  | { kind: 'domain'; value: string };

export interface Policy {
  assets: ReadonlyMap<string, AssetLimits>;
  maxExpiryHours: number;
  defaultExpiryHours: number;
  allowedRecipients: readonly RecipientRule[];
  approvalThresholds: ReadonlyMap<string, bigint>;
}

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyError';
  }
}

export type PolicyDecision =
  | { allowed: true; asset: string }
  | {
      allowed: false;
      code:
        | 'ASSET_NOT_ALLOWED'
        | 'RECIPIENT_NOT_ALLOWED'
        | 'EXPIRY_TOO_LONG'
        | 'PER_PAYMENT_LIMIT'
        | 'DAILY_BUDGET'
        | 'APPROVAL_REQUIRED';
      message: string;
    };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readAmountMap(
  raw: unknown,
  fieldName: string,
): Map<string, bigint> {
  if (!isRecord(raw)) {
    throw new PolicyError(`${fieldName} must be an object of asset amounts`);
  }

  const result = new Map<string, bigint>();
  for (const [rawAsset, rawAmount] of Object.entries(raw)) {
    if (typeof rawAmount !== 'string') {
      throw new PolicyError(
        `${fieldName}.${rawAsset} must be a decimal string amount`,
      );
    }
    let asset: string;
    let amount: bigint;
    try {
      asset = parseAsset(rawAsset).canonical;
      amount = parseAmountToStroops(rawAmount);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'invalid value';
      throw new PolicyError(`${fieldName}.${rawAsset} is invalid: ${detail}`);
    }
    if (result.has(asset)) {
      throw new PolicyError(`${fieldName} contains duplicate asset ${asset}`);
    }
    result.set(asset, amount);
  }
  return result;
}

function parseRecipientRule(raw: string): RecipientRule {
  const value = raw.toLowerCase();
  if (value.startsWith('*@') || value.startsWith('@')) {
    const domain = value.replace(/^\*?@/, '');
    if (!DOMAIN_PATTERN.test(domain)) {
      throw new PolicyError(`allowedRecipients entry "${raw}" is invalid`);
    }
    return { kind: 'domain', value: domain };
  }
  if (value.includes('@')) {
    if (!EMAIL_PATTERN.test(value)) {
      throw new PolicyError(`allowedRecipients entry "${raw}" is invalid`);
    }
    return { kind: 'email', value };
  }
  if (!DOMAIN_PATTERN.test(value)) {
    throw new PolicyError(`allowedRecipients entry "${raw}" is invalid`);
  }
  return { kind: 'domain', value };
}

export function parsePolicy(raw: unknown): Policy {
  if (!isRecord(raw)) {
    throw new PolicyError('Policy must be a JSON object');
  }

  if (!Array.isArray(raw['allowedAssets'])) {
    throw new PolicyError('allowedAssets must be an array of asset strings');
  }

  const allowedAssets: string[] = [];
  const seenAssets = new Set<string>();
  for (const entry of raw['allowedAssets']) {
    if (typeof entry !== 'string') {
      throw new PolicyError('allowedAssets entries must be strings');
    }
    let asset: string;
    try {
      asset = parseAsset(entry).canonical;
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'invalid value';
      throw new PolicyError(`allowedAssets entry "${entry}" is invalid: ${detail}`);
    }
    if (seenAssets.has(asset)) {
      throw new PolicyError(`allowedAssets contains duplicate asset ${asset}`);
    }
    seenAssets.add(asset);
    allowedAssets.push(asset);
  }

  const maxPerPayment = readAmountMap(
    raw['maxPerPayment'],
    'maxPerPayment',
  );
  const dailyBudget = readAmountMap(raw['dailyBudget'], 'dailyBudget');

  const maxExpiryHours = raw['maxExpiryHours'];
  if (
    typeof maxExpiryHours !== 'number' ||
    !Number.isFinite(maxExpiryHours) ||
    maxExpiryHours < 1 ||
    maxExpiryHours > 720
  ) {
    throw new PolicyError('maxExpiryHours must be a number between 1 and 720');
  }

  const defaultExpiryRaw = raw['defaultExpiryHours'];
  const defaultExpiryHours =
    defaultExpiryRaw === undefined
      ? Math.min(24, maxExpiryHours)
      : defaultExpiryRaw;
  if (
    typeof defaultExpiryHours !== 'number' ||
    !Number.isFinite(defaultExpiryHours) ||
    defaultExpiryHours < 1 ||
    defaultExpiryHours > maxExpiryHours
  ) {
    throw new PolicyError(
      'defaultExpiryHours must be a number between 1 and maxExpiryHours',
    );
  }

  if (!Array.isArray(raw['allowedRecipients'])) {
    throw new PolicyError('allowedRecipients must be an array');
  }
  const allowedRecipients = raw['allowedRecipients'].map((entry) => {
    if (typeof entry !== 'string' || entry.length === 0) {
      throw new PolicyError('allowedRecipients entries must be non-empty strings');
    }
    return parseRecipientRule(entry);
  });

  const assets = new Map<string, AssetLimits>();
  for (const asset of allowedAssets) {
    const perPaymentCap = maxPerPayment.get(asset);
    const daily = dailyBudget.get(asset);
    if (perPaymentCap === undefined) {
      throw new PolicyError(`maxPerPayment is missing allowed asset ${asset}`);
    }
    if (daily === undefined) {
      throw new PolicyError(`dailyBudget is missing allowed asset ${asset}`);
    }
    assets.set(asset, { perPaymentCap, dailyBudget: daily });
  }

  const approvalThresholds =
    raw['requireApprovalAbove'] === undefined
      ? new Map<string, bigint>()
      : readAmountMap(raw['requireApprovalAbove'], 'requireApprovalAbove');

  return {
    assets,
    maxExpiryHours,
    defaultExpiryHours,
    allowedRecipients,
    approvalThresholds,
  };
}

export function isRecipientAllowed(policy: Policy, email: string): boolean {
  const normalized = email.toLowerCase();
  const at = normalized.lastIndexOf('@');
  const domain = at >= 0 ? normalized.slice(at + 1) : '';
  return policy.allowedRecipients.some((rule) =>
    rule.kind === 'email'
      ? rule.value === normalized
      : rule.value === domain,
  );
}

export interface PolicyCheckInput {
  amountStroops: bigint;
  asset: string;
  recipientEmail: string;
  expiresInHours: number;
  spentTodayStroops: bigint;
  reservedStroops: bigint;
}

export function evaluatePolicy(
  policy: Policy,
  input: PolicyCheckInput,
): PolicyDecision {
  let asset: string;
  try {
    asset = parseAsset(input.asset).canonical;
  } catch {
    return {
      allowed: false,
      code: 'ASSET_NOT_ALLOWED',
      message: 'Asset is not allowed by policy',
    };
  }

  const limits = policy.assets.get(asset);
  if (!limits) {
    return {
      allowed: false,
      code: 'ASSET_NOT_ALLOWED',
      message:
        policy.assets.size === 0
          ? 'No assets are allowed by policy'
          : `Asset ${asset} is not allowed by policy`,
    };
  }

  if (input.expiresInHours > policy.maxExpiryHours) {
    return {
      allowed: false,
      code: 'EXPIRY_TOO_LONG',
      message: `Expiry exceeds the policy maximum of ${policy.maxExpiryHours} hours`,
    };
  }

  if (!isRecipientAllowed(policy, input.recipientEmail)) {
    return {
      allowed: false,
      code: 'RECIPIENT_NOT_ALLOWED',
      message:
        policy.allowedRecipients.length === 0
          ? 'No recipients are allowed by policy'
          : 'Recipient is not allowed by policy',
    };
  }

  const approvalThreshold = policy.approvalThresholds.get(asset);
  if (
    approvalThreshold !== undefined &&
    input.amountStroops >= approvalThreshold
  ) {
    return {
      allowed: false,
      code: 'APPROVAL_REQUIRED',
      message:
        'Payment requires human approval, which is not available in this MCP server',
    };
  }

  if (input.amountStroops > limits.perPaymentCap) {
    return {
      allowed: false,
      code: 'PER_PAYMENT_LIMIT',
      message: 'Amount exceeds the per-payment cap for this asset',
    };
  }

  if (
    input.spentTodayStroops + input.reservedStroops + input.amountStroops >
    limits.dailyBudget
  ) {
    return {
      allowed: false,
      code: 'DAILY_BUDGET',
      message: 'Payment would exceed the rolling 24-hour budget for this asset',
    };
  }

  return { allowed: true, asset };
}
