/**
 * Playwright configuration for the frontend e2e suite (issue #767).
 *
 * The suite runs against a tiny local **stub SDK** (see `e2e/stub-sdk.mjs`)
 * plus a stubbed Varial wallet, so it is fully deterministic and never
 * touches Stellar testnet, bridgelet-sdk, or a real extension.
 *
 * Two web servers start before the tests:
 *   1. `e2e/stub-sdk.mjs` on :4100: the SDK + Horizon surface.
 *   2. the Next.js dev server on :3000, pointed at the stub via env.
 *
 *   npm run test:e2e
 *   npm run test:e2e -- -g "claim success"
 *   npm run test:e2e -- --project=chromium
 */

import { defineConfig, devices } from '@playwright/test';

const STUB_PORT = 4100;
const STUB_URL = `http://localhost:${STUB_PORT}`;
const APP_URL = 'http://localhost:3000';

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  fullyParallel: false,
  // The stub SDK and dev server are shared by the whole suite, so run specs
  // serially locally as well as in CI to keep mutable stub state deterministic.
  workers: 1,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  reporter: process.env['CI'] ? 'github' : 'list',

  use: {
    baseURL: APP_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    // MSW's browser service worker must never take priority over the network
    // stub, so block it entirely; the tests drive real HTTP against the stub.
    serviceWorkers: 'block',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: [
    {
      command: 'node e2e/stub-sdk.mjs',
      url: `${STUB_URL}/__stub/requests`,
      reuseExistingServer: !process.env['CI'],
      timeout: 30_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { STUB_SDK_PORT: String(STUB_PORT), NEXT_PUBLIC_APP_URL: APP_URL },
    },
    {
      command: 'npm run dev',
      url: APP_URL,
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        // Point the app at the stub so the real Next proxy + claim flow hit
        // deterministic responses instead of a live SDK / Horizon / testnet.
        BRIDGELET_SDK_URL: STUB_URL,
        // Sentinel proving browser-reachable routes never fall back to a
        // shared server token (issue #1348).
        BRIDGELET_SDK_TOKEN: 'shared-admin-token-must-not-be-used',
        NEXT_PUBLIC_API_BASE_URL: STUB_URL,
        NEXT_PUBLIC_HORIZON_URL: `${STUB_URL}/horizon`,
        NEXT_PUBLIC_APP_URL: APP_URL,
        NEXT_PUBLIC_USE_MOCKS: 'false',
        NEXT_PUBLIC_CRYPTO_NETWORK: 'stellar-testnet',
        // Keep the experimental Varial sender-signing off (issue #766) so the
        // default send makes no request to /api/accounts/prepare.
        NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING: 'false',
        // Never fetch a live CoinGecko rate during the suite.
        NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.com',
        // Passkey claim flow (issues #1354-#1356) never uses live Soroban
        // testnet. The passkey spec intercepts Soroban RPC and records the
        // relay payload through the local stub.
        NEXT_PUBLIC_PASSKEY_CLAIM_ENABLED: 'true',
        // Soroban RPC must be HTTPS for smart-account-kit; Playwright intercepts
        // this origin in the passkey spec so no test ever reaches testnet.
        NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL: 'https://soroban-testnet.stellar.org',
        NEXT_PUBLIC_SMART_ACCOUNT_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
        NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH:
          'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
        NEXT_PUBLIC_SMART_ACCOUNT_WEBAUTHN_VERIFIER_ADDRESS:
          'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
      },
    },
  ],
});
