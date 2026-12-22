// @vitest-environment node

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'components', 'lib'];
const SOURCE_EXTENSIONS = /\.(ts|tsx|js|jsx)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx)$/;

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(fullPath);
    return [fullPath];
  });
}

const sourceFiles = SOURCE_DIRS.flatMap((dir) => walk(path.join(ROOT, dir))).filter(
  (file) => SOURCE_EXTENSIONS.test(file) && !TEST_FILE.test(file),
);

function relative(file: string): string {
  return path.relative(ROOT, file).replaceAll('\\', '/');
}

describe('claim-link browser storage removal (#1350)', () => {
  it('removes the legacy claim-link storage module', () => {
    expect(fs.existsSync(path.join(ROOT, 'lib', 'claim-links.ts'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'lib', 'claim-links.test.ts'))).toBe(false);
  });

  it('has no code path that writes a claim link to localStorage or sessionStorage', () => {
    const violations: string[] = [];
    const storageWrite = /(?:localStorage|sessionStorage)\s*\.\s*setItem\s*\([^;]*\)/g;
    const bracketWrite = /(?:localStorage|sessionStorage)\s*\[[^\]]*claim[^\]]*\]/gi;

    for (const file of sourceFiles) {
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes('rememberClaimLink')) {
        violations.push(`${relative(file)} references rememberClaimLink`);
      }

      for (const write of text.match(storageWrite) ?? []) {
        if (/claim/i.test(write)) {
          violations.push(`${relative(file)}: ${write.slice(0, 120)}`);
        }
      }

      for (const write of text.match(bracketWrite) ?? []) {
        violations.push(`${relative(file)}: ${write}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('keeps the history and confirmation screens free of browser storage writes', () => {
    for (const relativePath of [
      'components/send-history.tsx',
      'components/send-form/steps/confirm-step.tsx',
    ]) {
      const text = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
      expect(text, relativePath).not.toMatch(/\blocalStorage\b|\bsessionStorage\b/);
    }
  });

  it('limits the legacy key cleanup to removeItem inside a guarded try/catch', () => {
    const cleanup = fs.readFileSync(
      path.join(ROOT, 'components', 'legacy-claim-link-cleanup.tsx'),
      'utf8',
    );

    expect(cleanup).toContain('bridgelet_claim_links');
    expect(cleanup).toContain('removeItem');
    expect(cleanup).not.toMatch(/setItem/);
    expect(cleanup).toContain('try {');
    expect(cleanup).toContain('catch {');
  });
});
