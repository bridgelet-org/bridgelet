export const STROOPS_PER_UNIT = 10_000_000n;

const STELLAR_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;
const ASSET_CODE_PATTERN = /^[A-Z0-9]{1,12}$/;
const DECIMAL_AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/;

export class AmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AmountError';
  }
}

export interface ParsedAsset {
  canonical: string;
  code: string;
  issuer?: string;
  isNative: boolean;
}

export function isStellarPublicKey(value: string): boolean {
  return STELLAR_PUBLIC_KEY_PATTERN.test(value);
}

export function parseAsset(raw: string): ParsedAsset {
  if (raw === 'XLM' || raw === 'native') {
    return { canonical: 'XLM', code: 'XLM', isNative: true };
  }

  const parts = raw.split(':');
  if (parts.length !== 2) {
    throw new AmountError(
      'Asset must be "XLM", "native", or an issued asset in "CODE:ISSUER" form',
    );
  }

  const [code = '', issuer = ''] = parts;
  if (!ASSET_CODE_PATTERN.test(code) || !isStellarPublicKey(issuer)) {
    throw new AmountError(
      'Asset must be "XLM", "native", or an issued asset in "CODE:ISSUER" form',
    );
  }

  return {
    canonical: `${code}:${issuer}`,
    code,
    issuer,
    isNative: false,
  };
}

export function canonicalizeAsset(raw: string): string {
  return parseAsset(raw).canonical;
}

export function parseDecimalToStroops(raw: string): bigint {
  if (!DECIMAL_AMOUNT_PATTERN.test(raw)) {
    throw new AmountError(
      'Amount must be a decimal string with at most 7 decimal places',
    );
  }

  const [whole = '0', fraction = ''] = raw.split('.');
  return (
    BigInt(whole) * STROOPS_PER_UNIT +
    BigInt(fraction.padEnd(7, '0').slice(0, 7))
  );
}

export function parseAmountToStroops(raw: string): bigint {
  let stroops: bigint;
  try {
    stroops = parseDecimalToStroops(raw);
  } catch {
    throw new AmountError(
      'Amount must be a positive decimal string with at most 7 decimal places',
    );
  }

  if (stroops <= 0n) {
    throw new AmountError('Amount must be greater than zero');
  }

  return stroops;
}

export function formatStroops(stroops: bigint): string {
  if (stroops < 0n) {
    throw new AmountError('Stroops cannot be negative');
  }

  const whole = stroops / STROOPS_PER_UNIT;
  const fraction = (stroops % STROOPS_PER_UNIT)
    .toString()
    .padStart(7, '0')
    .replace(/0+$/, '');

  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}
