const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*\b/g;
const CLAIM_LINK_PATTERN =
  /(?:https?:\/\/[^\s"'<>]+)?\/(?:claim|c)\/[A-Za-z0-9._~%+-]+(?:[?#][^\s"'<>]*)?/gi;
const SENSITIVE_KEY_PATTERN =
  /claim|jwt|token|secret|authorization|signedchallenge|claimurl/i;

export type RedactionCategory =
  | 'claim_url'
  | 'jwt'
  | 'secret'
  | 'sensitive_key';

export interface RedactionAuditEvent {
  tool?: string;
  phase?: string;
  hits: number;
  categories: RedactionCategory[];
}

export type RedactionAuditSink = (event: RedactionAuditEvent) => void;

export interface RedactorOptions {
  secrets?: readonly string[];
  onAudit?: RedactionAuditSink;
}

export interface RedactionContext {
  tool?: string;
  phase?: string;
}

interface HitTracker {
  hits: number;
  categories: Set<RedactionCategory>;
}

function createTracker(): HitTracker {
  return { hits: 0, categories: new Set() };
}

export class Redactor {
  private readonly secrets: string[];
  private readonly onAudit?: RedactionAuditSink;

  constructor(
    extraSecretsOrOptions: readonly string[] | RedactorOptions = [],
  ) {
    if (Array.isArray(extraSecretsOrOptions)) {
      this.secrets = extraSecretsOrOptions.filter((secret) => secret.length >= 4);
      return;
    }
    const options = extraSecretsOrOptions as RedactorOptions;
    this.secrets = (options.secrets ?? []).filter(
      (secret) => secret.length >= 4,
    );
    this.onAudit = options.onAudit;
  }

  redactText(value: string, context: RedactionContext = {}): string {
    const tracker = createTracker();
    const result = this.redactTextWithTracker(value, tracker);
    this.finish(tracker, context);
    return result;
  }

  redactValue(value: unknown, context: RedactionContext = {}): unknown {
    const tracker = createTracker();
    const result = this.redactValueWithTracker(value, tracker);
    this.finish(tracker, context);
    return result;
  }

  private redactTextWithTracker(value: string, tracker: HitTracker): string {
    let result = value;
    for (const secret of this.secrets) {
      const occurrences = result.split(secret).length - 1;
      if (occurrences > 0) {
        tracker.hits += occurrences;
        tracker.categories.add('secret');
        result = result.split(secret).join('[redacted]');
      }
    }
    result = result.replace(CLAIM_LINK_PATTERN, () => {
      tracker.hits += 1;
      tracker.categories.add('claim_url');
      return '[redacted]';
    });
    result = result.replace(JWT_PATTERN, () => {
      tracker.hits += 1;
      tracker.categories.add('jwt');
      return '[redacted]';
    });
    return result;
  }

  private redactValueWithTracker(value: unknown, tracker: HitTracker): unknown {
    if (typeof value === 'string') {
      return this.redactTextWithTracker(value, tracker);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactValueWithTracker(item, tracker));
    }
    if (typeof value === 'object' && value !== null) {
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
          tracker.hits += 1;
          tracker.categories.add('sensitive_key');
          output[key] = '[redacted]';
        } else {
          output[key] = this.redactValueWithTracker(item, tracker);
        }
      }
      return output;
    }
    return value;
  }

  private finish(tracker: HitTracker, context: RedactionContext): void {
    if (tracker.hits === 0 || !this.onAudit) return;
    this.onAudit({
      ...(context.tool !== undefined ? { tool: context.tool } : {}),
      ...(context.phase !== undefined ? { phase: context.phase } : {}),
      hits: tracker.hits,
      categories: [...tracker.categories],
    });
  }
}
