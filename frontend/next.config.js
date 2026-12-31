/** @type {import('next').NextConfig} */

function envOrigin(value) {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

const plausibleOrigin =
  envOrigin(process.env.NEXT_PUBLIC_PLAUSIBLE_API_HOST) ?? 'https://plausible.io';
const scriptSources = [...new Set(["'self'", plausibleOrigin])];
const connectSources = [
  ...new Set(
    [
      "'self'",
      plausibleOrigin,
      'https://api.coingecko.com',
      'https://horizon-testnet.stellar.org',
      'https://horizon.stellar.org',
      envOrigin(process.env.NEXT_PUBLIC_API_BASE_URL),
      envOrigin(process.env.NEXT_PUBLIC_HORIZON_URL),
      envOrigin(process.env.NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL) ??
        'https://soroban-testnet.stellar.org',
    ].filter(Boolean),
  ),
];
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  `script-src ${scriptSources.join(' ')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src ${connectSources.join(' ')}`,
  'report-uri /api/csp-report',
  'report-to csp-endpoint',
].join('; ');

const nextConfig = {
  reactStrictMode: true,
  turbopack: {
    root: __dirname,
  },

  /**
   * HTTP response headers applied per-route.
   *
   * /claim/[token] places the claim credential in the URL path, which means
   * it would be forwarded in the `Referer` request header to every
   * sub-resource loaded on that page (fonts, analytics beacons, images).
   * Because this token authorises a fund sweep, leaking it to a third-party
   * CDN or analytics endpoint before the recipient claims is a genuine
   * funds-security risk (see issue #392 and docs/security-model.mdx §Claim
   * Token Security).
   *
   * `Referrer-Policy: no-referrer` ensures the browser sends no `Referer`
   * header at all for any navigation *away from* or sub-resource *loaded on*
   * the claim page.  This is the most conservative choice and is appropriate
   * here because:
   *   1. The claim page has no SEO value that depends on referrer analytics.
   *   2. No third-party widgets on this page need the origin URL to function.
   *   3. The alternative (`strict-origin-when-cross-origin`) would still
   *      send the full path (including the token) to same-origin sub-resources,
   *      which is unnecessarily broad.
   *
   * Note: the path segment decision (vs. URL fragment `#token=...`) is
   * documented in docs/security-model.mdx under "Claim Token Placement".
   */
  // The SDK builds claim links as `<CLAIM_BASE_URL>/c/<token>`; this app's route is
  // /claim/[token]. A rewrite (not a redirect) keeps the token out of an extra hop.
  async rewrites() {
    return [{ source: '/c/:token', destination: '/claim/:token' }];
  },

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            // Report-only while the policy is validated against Next.js inline
            // bootstrap scripts and the theme initializer. See
            // docs/security-model.mdx for the report-only to enforce plan.
            key: 'Content-Security-Policy-Report-Only',
            value: contentSecurityPolicy,
          },
          {
            key: 'Reporting-Endpoints',
            value: 'csp-endpoint="/api/csp-report"',
          },
        ],
      },
      {
        source: '/c/:token',
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      },
      {
        // Matches /claim/<any-token>: Next.js header source patterns use
        // :param notation, not the [param] file-system convention.
        source: '/claim/:token',
        headers: [
          {
            key: 'Referrer-Policy',
            value: 'no-referrer',
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
