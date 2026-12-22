import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(process.cwd(), 'scripts', 'check-env.mjs');

function runCheck(overrides) {
  return spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      BRIDGELET_SDK_URL: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      ...overrides,
    },
  });
}

describe('check-env (#762)', () => {
  it('flags every required variable when the environment is empty', () => {
    const result = runCheck({});

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('BRIDGELET_SDK_URL');
    expect(result.stderr).toContain('RESEND_API_KEY');
    expect(result.stderr).toContain('EMAIL_FROM');
  });

  it('treats blank and whitespace-only values as missing', () => {
    const result = runCheck({
      BRIDGELET_SDK_URL: 'https://example.test',
      EMAIL_FROM: 'sender@example.test',
      RESEND_API_KEY: '   ',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('RESEND_API_KEY');
    expect(result.stderr).not.toContain('BRIDGELET_SDK_URL');
  });

  it('passes when every required variable is set', () => {
    const result = runCheck({
      BRIDGELET_SDK_URL: 'https://example.test',
      EMAIL_FROM: 'sender@example.test',
      RESEND_API_KEY: 'test-key',
    });

    expect(result.status).toBe(0);
  });
});
