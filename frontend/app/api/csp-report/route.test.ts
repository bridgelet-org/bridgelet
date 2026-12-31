import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/csp-report/route';

let ipCounter = 0;

function makeReportRequest(
  body: unknown,
  options: { ip?: string; contentType?: string } = {},
): Request {
  ipCounter += 1;
  const ip = options.ip ?? `10.1.0.${ipCounter}`;
  return new Request('http://localhost:3000/api/csp-report', {
    method: 'POST',
    headers: {
      'Content-Type': options.contentType ?? 'application/csp-report',
      'x-forwarded-for': ip,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/csp-report (#1378)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs only blockedUri, directive, and page for legacy application/csp-report payloads', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await POST(
      makeReportRequest({
        'csp-report': {
          'document-uri': 'https://bridgelet.example/send?draft=1',
          referrer: 'https://secret.referrer.example/',
          'violated-directive': 'script-src-elem',
          'effective-directive': 'script-src',
          'blocked-uri': 'https://evil.example/payload.js?token=abc',
          'original-policy': "default-src 'self'",
          'source-file': 'https://bridgelet.example/send',
        },
      }),
    );

    expect(res.status).toBe(204);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [prefix, logged] = warnSpy.mock.calls[0] ?? [];
    expect(prefix).toBe('[csp-report]');
    expect(logged).toEqual({
      blockedUri: 'https://evil.example/payload.js',
      directive: 'script-src',
      page: 'https://bridgelet.example/send',
    });
  });

  it('accepts Reporting API v1 application/reports+json arrays and redacts claim tokens', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await POST(
      makeReportRequest(
        [
          {
            type: 'csp-violation',
            url: 'https://bridgelet.example/c/super-secret-claim-token-123',
            body: {
              blockedURL: 'inline',
              effectiveDirective: 'style-src-attr',
              documentURL: 'https://bridgelet.example/claim/super-secret-claim-token-123?foo=bar',
            },
          },
        ],
        { contentType: 'application/reports+json' },
      ),
    );

    expect(res.status).toBe(204);
    expect(warnSpy).toHaveBeenCalledWith('[csp-report]', {
      blockedUri: 'inline',
      directive: 'style-src-attr',
      page: 'https://bridgelet.example/claim/[redacted]',
    });
  });

  it('rejects malformed JSON, non-CSP payloads, and oversized bodies', async () => {
    const badJson = await POST(makeReportRequest('{not-json'));
    expect(badJson.status).toBe(400);

    const nonCsp = await POST(makeReportRequest({ hello: 'world' }));
    expect(nonCsp.status).toBe(400);

    const huge = await POST(
      makeReportRequest({
        'csp-report': {
          'blocked-uri': 'https://evil.example/' + 'a'.repeat(17_000),
          'effective-directive': 'script-src',
          'document-uri': 'https://bridgelet.example/',
        },
      }),
    );
    expect(huge.status).toBe(413);
  });

  it('rate limits repeated submissions from the same IP', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ip = '198.51.100.77';
    const payload = {
      'csp-report': {
        'blocked-uri': 'https://evil.example/script.js',
        'effective-directive': 'script-src',
        'document-uri': 'https://bridgelet.example/',
      },
    };

    for (let i = 0; i < 30; i += 1) {
      const ok = await POST(makeReportRequest(payload, { ip }));
      expect(ok.status).toBe(204);
    }

    const limited = await POST(makeReportRequest(payload, { ip }));
    expect(limited.status).toBe(429);
  });
});
