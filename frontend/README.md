# Bridgelet Frontend

Reference Next.js UI for initiating and claiming crypto payments.

## Tech stack

- Next.js 16 (App Router)
- TypeScript 5 in strict mode
- Tailwind CSS 4

## Local setup

1. Install dependencies:

   ```bash
   cd frontend
   npm install
   ```

2. Configure environment variables:

   ```bash
   cp .env.example .env.local
   ```

3. Start development server:

   ```bash
   npm run dev
   ```

4. Open [http://localhost:3000](http://localhost:3000).

## Deploying

The frontend needs its SDK URL, the SDK's auth/JWT configuration, and a CORS
origin that includes the frontend. The most common failures are the wrong SDK
port and a CORS origin that does not include the frontend.

### Required environment variables

| Variable | Visibility | Purpose | Must match |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | browser | Public URL of this frontend (for example `https://bridgelet.vercel.app`); used to build and validate share/claim links | The SDK's `CLAIM_BASE_URL` |
| `NEXT_PUBLIC_API_BASE_URL` | browser | Public SDK URL the browser calls for `/claims/*` | SDK host/port, with CORS allowing this origin |
| `BRIDGELET_SDK_URL` | server-only | SDK URL used by server Route Handlers (auth challenge/verify and account create/lookup) | SDK host/port (may be internal) |
| `GMAIL_USER` | server-only | Gmail address used to send the claim-link email; the route prefers Gmail when both Gmail variables are set | A Gmail account used for testing |
| `GMAIL_APP_PASSWORD` | server-only | Gmail app password for `GMAIL_USER` (not the normal account password) | An app password for that Gmail account |
| `RESEND_API_KEY` | server-only | Fallback email provider key, used only when Gmail is not configured | A Resend account key |
| `EMAIL_FROM` | server-only | Fallback `from` address for Resend | A domain verified in Resend |

- **Email sending is a testing setup.** Gmail with an app password is used first; emails may land in spam, and a proper sender domain is future work. When Gmail is not configured, the route falls back to Resend using `RESEND_API_KEY` and `EMAIL_FROM`; optional `EMAIL_REPLY_TO` and `EMAIL_TO` overrides are described in `.env.example`.

- **Browser vs server.** Anything prefixed `NEXT_PUBLIC_` is inlined into the
  browser bundle and must never hold a secret. `BRIDGELET_SDK_URL` is read only
  inside `app/api/**/route.ts` and never reaches the client.
- **SDK port.** The SDK listens on the port set in *its own* `.env` (3001 in our
  setup), which is different from this frontend's 3000. Point both
  `NEXT_PUBLIC_API_BASE_URL` and `BRIDGELET_SDK_URL` at the SDK, not the app.
- **Sender sessions.** Connecting Varial asks the sender to sign in with a
  challenge from `POST /api/auth/challenge`; `POST /api/auth/verify` exchanges
  it for an SDK-issued sender JWT stored in an httpOnly `bridgelet_session`
  cookie. Every `/api/accounts*` route handler requires that cookie and forwards
  the user's token, returning `401` before calling the SDK when it is absent.
  Signing out expires the cookie. Claim links are minted on demand and are never
  written to `localStorage` or `sessionStorage`.
- **Security headers.** `next.config.js` sends a
  `Content-Security-Policy-Report-Only` header on every route. See
  [`docs/security-model.mdx`](../docs/security-model.mdx) for the policy and the
  report-only to enforce plan.
- **Claim links.** Set the SDK's `CLAIM_BASE_URL` to the public frontend URL
  (`NEXT_PUBLIC_APP_URL`) so the link a recipient receives points at this app.
- **Build-time URL.** `NEXT_PUBLIC_APP_URL` is inlined into the browser bundle
  at build time. Set it before deploying and redeploy after changing it. If it
  is missing, the app uses the Vercel production hostname or the request origin
  and hides the share card when no valid URL can be resolved.
- **CORS.** The SDK must allow this frontend's origin so browser calls to
  `/claims/*` succeed.

### Function duration

`app/api/accounts/route.ts` sets `maxDuration = 60` because creating an
ephemeral account provisions an on-chain account and can take tens of seconds
(plus cold starts). On a host with a lower serverless limit, raise the limit for
this route or deploy it on a long-running runtime; otherwise the request is
killed mid-flight.

### Fail fast

Validate the required variables before building or starting:

```bash
npm run check-env
```

This exits non-zero with a readable list when `BRIDGELET_SDK_URL`,
`RESEND_API_KEY`, or `EMAIL_FROM` are missing, instead of failing on the first
request.

## Routes

- `/` homepage placeholder
- `/send` sender flow placeholder
- `/claim/[token]` recipient claim placeholder

## Send flow

The send form (`components/send-form/`) is a three-step wizard: **Connect** → **Details** → **Confirm**.

The details step (`steps/details-step.tsx`) collects the payment details:

- **Recipient name** and **recipient email**: both optional; the email format is validated when provided.
- **Amount**: required, must be greater than 0.
- **Asset**: `XLM` or `USDC` (defaults to `XLM`).
- A live **XLM → USD conversion** is shown under the amount field, using the CoinGecko rate from `lib/xlm-price.ts` (cached for 60 seconds, hidden if the rate is unavailable).

Validation runs on submit and then re-runs on every change so errors clear as soon as the input becomes valid. Errors are announced to assistive technology via `role="alert"` and linked to their fields with `aria-describedby`/`aria-invalid`.

## FAQ accordion

The homepage now includes an accessible FAQ accordion covering:

- What is an ephemeral account?
- Do recipients need a wallet?
- What happens if the payment is unclaimed?
- Is it safe?

The component uses keyboard navigation and WAI-ARIA accordion patterns so users can open and close items using Enter, Space, Arrow Up/Down, Home, and End.

## SDK wrapper (`lib/bridgelet.ts`)

`lib/bridgelet.ts` is the typed entry point for the bridgelet-sdk API. The confirm step of the send form creates ephemeral accounts through it:

```ts
import { createEphemeralAccount, type EphemeralAccount } from '@/lib/bridgelet';

const account: EphemeralAccount = await createEphemeralAccount({
  fundingSource: senderPublicKey,
  recovery_address: senderPublicKey,
  amount: '25',
  expiresIn: 86400,
});
```

- **Auth**: the wrapper never sends credentials from the browser. Requests go to this app's own `app/api/accounts/*` route handlers, which require the httpOnly `bridgelet_session` cookie and forward that user's SDK token as `Authorization: Bearer`. Missing or expired sessions return `401` before any SDK call.
- **Errors**: non-2xx responses are parsed into typed errors: `RateLimitError` on 429 (exposes `retryAfter`) and `BridgeletApiError` otherwise (exposes `statusCode` and the backend error code). `lib/account-errors.ts` maps these to user-facing messages.
- **Retries**: transient network failures and 5xx responses are retried with exponential backoff by the underlying `BridgeletClient` (`lib/create-bridgelet-client.ts`).

## Varial sender signing (experimental, off by default)

The confirm step can optionally ask Varial to sign the account-creation
transaction. This experiment is **disabled by default** because the SDK does
not implement `POST /accounts/prepare` yet, so enabling it only adds a request
that is expected to 404 before falling back to backend signing.

- `NEXT_PUBLIC_ENABLE_VARIAL_SENDER_SIGNING`: set to `true` (or `1`/`on`/`yes`)
  to opt in; empty or `false` keeps the default backend-signing-only path.
- With the flag off, the default send makes **no** request to
  `/api/accounts/prepare`.
- The dormant code (`lib/varial-sender-signing.ts`,
  `app/api/accounts/prepare/route.ts`) is kept for the SDK follow-up described
  in [`docs/experiments/varial-sender-signing.md`](../docs/experiments/varial-sender-signing.md).

## Passkey smart-account claims (off by default)

`NEXT_PUBLIC_PASSKEY_CLAIM_ENABLED=true` adds a second option to an available
claim: "No wallet? Create one with a passkey". With the flag unset or false,
the claim page behaves exactly as before. When enabled, the following public
kit settings are required; if any are missing or malformed the option is hidden
and a note tells the recipient to use a Stellar wallet address instead.

- `NEXT_PUBLIC_SMART_ACCOUNT_RPC_URL`: HTTPS Soroban RPC URL (`smart-account-kit` rejects plain HTTP).
- `NEXT_PUBLIC_SMART_ACCOUNT_NETWORK_PASSPHRASE`: Stellar network passphrase.
- `NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH`: 64-character hex smart-account WASM hash.
- `NEXT_PUBLIC_SMART_ACCOUNT_WEBAUTHN_VERIFIER_ADDRESS`: `C...` verifier contract.
- `NEXT_PUBLIC_SMART_ACCOUNT_RP_ID` / `NEXT_PUBLIC_SMART_ACCOUNT_RP_NAME`:
  optional WebAuthn relying-party overrides.

The flow asks the browser for a platform passkey, creates the smart account
locally with `smart-account-kit`, asks the backend to sponsor deployment via
`POST /claims/smart-account/relay`, then redeems the claim to the resulting
`C...` smart-account address. The claim token, passkey credential, and address
are never written to `localStorage` or `sessionStorage`.

`IndexedDBStorage` from `smart-account-kit` stores the kit's own records in the
`smart-account-kit` IndexedDB database:

- `credentials`: the credential ID (base64url), public key bytes, associated
  smart-account contract ID, optional nickname, timestamps, optional passkey
  transport/backup metadata (`transports`, `deviceType`, `backedUp`,
  `isPrimary`), context rule ID when known, and deployment status/provenance
  fields (deployment error, transaction hashes, ledger, WASM hash, birth
  constructor-args hash, association flag).
- `session`: the most recently connected wallet's contract ID, credential ID,
  and connection/expiry timestamps.

The browser/password manager holds the private passkey; Bridgelet never sees or
stores a seed phrase, and adding another signer or recovering with a different
passkey is not available in this claim flow yet. Smart-account usage shown in
this app is testnet and unaudited.

## Quality checks

- Type-check only:

  ```bash
  npm run typecheck
  ```

- Unit tests:

  ```bash
  npm test
  ```

  This runs the Vitest suite, including the account-route authorization tests,
  session-cookie helpers, claim-link storage regression scan, and header checks.
  CI runs the unit tests and the Playwright authorization regression spec.

- E2E tests (Playwright → `http://localhost:3000`):

  ```bash
  npx playwright install chromium   # one-time
  npm run test:e2e
  ```

  The suite is hermetic: it starts a local stub SDK + Horizon
  (`e2e/stub-sdk.mjs`) and replaces Varial with a `window.postMessage`
  responder (`e2e/fixtures.ts`), so it never touches Stellar testnet, the real
  SDK, a browser extension, or any secret. Optionally, a full manual testnet
  smoke test can be run against a real SDK instance: see
  [`../TESTING.md`](../TESTING.md).

  Run only the #1285 authorization regression cases with:

  ```bash
  npm run test:e2e -- authorization.spec.ts
  ```

- Production build:

  ```bash
  npm run build
  ```
