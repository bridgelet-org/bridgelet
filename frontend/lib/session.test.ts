// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSessionToken, sessionCookieOptions } from '@/lib/session';

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function token(payload: Record<string, unknown>): string {
  return [base64url({ alg: 'HS256', typ: 'JWT' }), base64url(payload), 'signature'].join('.');
}

const now = Math.floor(Date.now() / 1000);

describe('session cookie helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses secure, httpOnly, SameSite=Lax cookies in production', () => {
    vi.stubEnv('NODE_ENV', 'production');

    expect(sessionCookieOptions(3600)).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/',
      maxAge: 3600,
    });
  });

  it('does not require Secure on local HTTP development', () => {
    vi.stubEnv('NODE_ENV', 'development');

    expect(sessionCookieOptions(60).secure).toBe(false);
  });

  it('expires the cookie when maxAge is zero or negative', () => {
    expect(sessionCookieOptions(0).maxAge).toBe(0);
    expect(sessionCookieOptions(-5).maxAge).toBe(0);
  });

  it('accepts a valid sender token', () => {
    const value = token({
      sub: 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI',
      role: 'sender',
      type: 'api',
      exp: now + 3600,
    });

    expect(readSessionToken(value)).toEqual({
      address: 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI',
      expiresAt: (now + 3600) * 1000,
    });
  });

  it.each([
    ['missing sub', { role: 'sender', type: 'api', exp: now + 3600 }],
    ['expired', { sub: 'GABC', role: 'sender', type: 'api', exp: now - 60 }],
    ['wrong role', { sub: 'GABC', role: 'admin', type: 'api', exp: now + 3600 }],
    ['wrong type', { sub: 'GABC', role: 'sender', type: 'admin', exp: now + 3600 }],
  ])('rejects a token with %s', (_label, payload) => {
    expect(readSessionToken(token(payload))).toBeNull();
  });
});
