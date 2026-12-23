const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*\b/g;
const CLAIM_LINK_PATTERN =
  /(?:https?:\/\/[^\s"'<>]*)?\/(?:claim|c)\/[A-Za-z0-9._~%+-]+/gi;
const SENSITIVE_KEY_PATTERN =
  /claim|jwt|token|secret|authorization|signedchallenge|claimurl/i;

export class Redactor {
  private readonly secrets: string[];

  constructor(extraSecrets: readonly string[] = []) {
    this.secrets = extraSecrets.filter((secret) => secret.length >= 4);
  }

  redactText(value: string): string {
    let result = value;
    for (const secret of this.secrets) {
      result = result.split(secret).join('[redacted]');
    }
    return result
      .replace(CLAIM_LINK_PATTERN, '[redacted]')
      .replace(JWT_PATTERN, '[redacted]');
  }

  redactValue(value: unknown): unknown {
    if (typeof value === 'string') {
      return this.redactText(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactValue(item));
    }
    if (typeof value === 'object' && value !== null) {
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        output[key] = SENSITIVE_KEY_PATTERN.test(key)
          ? '[redacted]'
          : this.redactValue(item);
      }
      return output;
    }
    return value;
  }
}
