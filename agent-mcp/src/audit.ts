import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RedactionAuditEvent } from './redact.js';

export const AUDIT_LOG_FILE_NAME = 'audit.log';

export class AuditLog {
  private readonly stateDir: string;
  private readonly filePath: string;

  constructor(stateDir: string) {
    this.stateDir = resolve(stateDir);
    this.filePath = join(this.stateDir, AUDIT_LOG_FILE_NAME);
  }

  recordRedaction(event: RedactionAuditEvent): void {
    const entry = {
      timestamp: new Date().toISOString(),
      event: 'redaction',
      ...(event.tool !== undefined ? { tool: event.tool } : {}),
      ...(event.phase !== undefined ? { phase: event.phase } : {}),
      hits: event.hits,
      categories: event.categories,
    };
    try {
      mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      try {
        process.stderr.write('Agent audit log write failed\n');
      } catch {
        // Never fail a tool call because the audit log is unavailable.
      }
    }
  }
}
