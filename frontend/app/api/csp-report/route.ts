import { NextResponse } from 'next/server';

const MAX_BODY_BYTES = 16_384;
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const requestLog = new Map<string, number[]>();

type CspSummary = {
  blockedUri: string;
  directive: string;
  page: string;
};

function clientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const recent = (requestLog.get(key) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    requestLog.set(key, recent);
    return true;
  }
  recent.push(now);
  requestLog.set(key, recent);
  return false;
}

/**
 * Redacts claim capability tokens (`/claim/<token>`, `/c/<token>`), query strings,
 * and URL fragments before logging so sensitive credentials are never recorded.
 */
function sanitizeUri(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const trimmed = raw.trim();
  if (!trimmed) return 'unknown';

  // Preserve special CSP keywords like 'inline', 'eval', 'self', 'data', 'blob'.
  if (!trimmed.includes('/') && !trimmed.includes(':')) {
    return trimmed.slice(0, 128);
  }

  try {
    const parsed = new URL(trimmed, 'https://bridgelet.invalid');
    const redactedPath = parsed.pathname.replace(/^\/(claim|c)\/[^/]+/, '/$1/[redacted]');
    if (parsed.origin === 'https://bridgelet.invalid') {
      return redactedPath.slice(0, 256);
    }
    return `${parsed.origin}${redactedPath}`.slice(0, 256);
  } catch {
    return trimmed.split(/[?#]/)[0]?.slice(0, 256) || 'unknown';
  }
}

function sanitizeDirective(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const clean = raw.trim().split(/\s+/)[0] ?? '';
  return clean ? clean.slice(0, 64) : 'unknown';
}

function extractReports(payload: unknown): CspSummary[] | null {
  if (!payload || typeof payload !== 'object') return null;

  // Legacy application/csp-report payload: { "csp-report": { ... } }
  if (!Array.isArray(payload) && 'csp-report' in payload) {
    const report = (payload as Record<string, unknown>)['csp-report'];
    if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
    const r = report as Record<string, unknown>;
    return [
      {
        blockedUri: sanitizeUri(r['blocked-uri']),
        directive: sanitizeDirective(r['effective-directive'] ?? r['violated-directive']),
        page: sanitizeUri(r['document-uri']),
      },
    ];
  }

  // Reporting API v1 application/reports+json payload: [{ type: "csp-violation", url, body: { ... } }]
  const items = Array.isArray(payload) ? payload : [payload];
  const summaries: CspSummary[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec['type'] !== 'csp-violation') continue;
    const body = (rec['body'] && typeof rec['body'] === 'object' ? rec['body'] : {}) as Record<
      string,
      unknown
    >;
    summaries.push({
      blockedUri: sanitizeUri(body['blockedURL'] ?? body['blocked-uri']),
      directive: sanitizeDirective(
        body['effectiveDirective'] ?? body['effective-directive'] ?? body['violated-directive'],
      ),
      page: sanitizeUri(body['documentURL'] ?? body['document-uri'] ?? rec['url']),
    });
  }

  return summaries.length > 0 ? summaries : null;
}

export async function POST(request: Request) {
  if (isRateLimited(clientKey(request))) {
    return NextResponse.json(
      { error: 'Too many requests. Please try again shortly.' },
      { status: 429 },
    );
  }

  const rawText = await request.text();
  if (Buffer.byteLength(rawText, 'utf8') > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Report payload too large' }, { status: 413 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const reports = extractReports(payload);
  if (!reports) {
    return NextResponse.json({ error: 'Invalid CSP violation report payload' }, { status: 400 });
  }

  for (const entry of reports) {
    console.warn('[csp-report]', entry);
  }

  return new NextResponse(null, { status: 204 });
}
