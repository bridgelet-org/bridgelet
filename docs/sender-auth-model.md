# Sender Auth Model for `/send`

## Decision

**Option B: Wallet-based auth via Freighter** is the chosen approach for the `/send` page.

## Options Evaluated

| Option | Description | Verdict |
|--------|-------------|---------|
| A: API key in env | Caller includes a static `X-API-Key` header from `.env`. Suits backend org integrations. | ❌ Rejected for browser UI: key would leak in the JS bundle. |
| B: Wallet-based auth (Freighter) | Sender connects Freighter browser extension. The public key identifies them; transaction signing is the implicit proof of auth. | ✅ **Chosen.** Native to Stellar, non-custodial, already supported by `lib/wallet.ts`. |
| C: No auth (open send) | `/send` is fully open with no identity check. | ❌ Rejected for MVP: unmitigated spam/abuse risk without rate-limiting. |

## How It Works

1. The sender connects Freighter on `/send` and sees an explicit **Sign in with Freighter** action.
2. `POST /api/auth/challenge` asks the SDK for a challenge for the connected Stellar address.
3. Freighter signs the challenge.
4. `POST /api/auth/verify` exchanges the signed challenge for an SDK-issued sender JWT.
5. The Next.js verify route stores the JWT in the httpOnly, Secure (in production), SameSite=Lax `bridgelet_session` cookie.
6. Every `/api/accounts*` route requires that cookie and forwards the user's token to the SDK. It never falls back to a shared server token.
7. `POST /api/auth/sign-out` expires the cookie. Signing in with a different address replaces the session.

## Security Notes

- The sender JWT is never exposed to browser JavaScript, `localStorage`, `sessionStorage`, event payloads, or `NEXT_PUBLIC_*` variables.
- Accounts routes return `401` before calling the SDK when the session cookie is absent, invalid, or expired.
- Mutation routes enforce the same-origin check before forwarding to the SDK.
- `POST /api/accounts` rate limits independently per client IP and per authenticated session.
- Claim links are minted on demand and are never persisted in browser storage.
- LOBSTR (mobile wallet) is supported via a paste-your-public-key fallback already wired in `lib/wallet.ts`.
- For server-side / org integrations that call the Bridgelet API from a backend, an env-level API key (Option A) remains viable. That flow should be documented separately in an integration guide.

## Files Changed

| File | Change |
|------|--------|
| `frontend/components/send-form/steps/connect-step.tsx` | Connect then sign in with Freighter |
| `frontend/lib/auth-client.ts` | Challenge/sign/verify flow and session-address replacement |
| `frontend/app/api/auth/challenge/route.ts` | Same-origin challenge proxy |
| `frontend/app/api/auth/verify/route.ts` | Verify proxy and httpOnly session cookie |
| `frontend/app/api/auth/session/route.ts` | Read current session without exposing token |
| `frontend/app/api/auth/sign-out/route.ts` | Expire session cookie |
| `frontend/lib/session.ts` | Session cookie parsing and options |
| `frontend/app/api/accounts/_proxy.ts` | Require session, forward user token, rate limit |
| `frontend/app/send/history/page.tsx` | Server-side session gate for history |

## References

- [Freighter browser extension](https://freighter.app)
- [Freighter JS API docs](https://docs.freighter.app)
- [`docs/security-model.mdx`](./security-model.mdx)
