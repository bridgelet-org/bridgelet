# LocalStorage Data Exposure Review Checklist

This checklist covers all frontend localStorage usage to ensure no sensitive data is ever stored in localStorage, and that all stored data is accounted for and secure.

## Core Wallet Storage Verification (`bridgelet_wallet`)
- [ ] Verify that `bridgelet_wallet` (used in `frontend/lib/wallet.ts`) only ever stores `publicKey` and `type` properties from the `ConnectedWallet` interface, never any secret key material
- [ ] Confirm `persistWallet()` function only accepts and stringifies the `ConnectedWallet` type, which is strictly limited to `{ publicKey: string; type: WalletType }`
- [ ] Verify that generated wallets' secret keys are never persisted to localStorage or any other persistent storage
- [ ] Confirm no other code in the codebase writes additional properties to the `bridgelet_wallet` localStorage entry
- [ ] Verify `clearPersistedWallet()` properly removes the `bridgelet_wallet` entry from localStorage when a wallet is disconnected

## Analytics Identity Storage Verification (`bridgelet_anonymous_id`)
Added because `docs/analytics-spec.md` §3.1 specifies `anonymous_id` as a "Client-generated UUID, persisted in localStorage" (and §9.3 makes it the primary cross-session identifier). It is a persistent, cross-session value, so it gets its own section rather than a line in the inventory.
- [ ] Verify the stored value is a random UUID v4 and nothing else: no wallet address, email, claim token or other user-derived data
- [ ] Verify the ID is generated with `crypto.randomUUID()` where available, and that any fallback generator is documented
- [ ] Verify the ID is only minted and written **after** analytics consent is granted and Do Not Track is checked (writing the ID is itself the storage access consent rules cover)
- [ ] Verify the ID is deleted from storage when consent is rejected or withdrawn
- [ ] Verify the value read back from storage is validated (UUID format) before it is sent in event payloads
- [ ] Verify a documented retention period or maximum lifetime exists for the ID, and that the privacy notice describes it
- [ ] Verify blocked or full storage degrades safely (no throw into the page; documented fallback value)
- [ ] Verify the companion `sessionStorage` keys (`bridgelet_session_id`, `bridgelet_session_last_activity`) hold only a UUID and a timestamp and are covered by the same consent purge

### Pre-ship run: `anonymous_id` (December 2026)
A static run of the section above against the current implementation, before the identifier is relied on in production. **Nothing was executed**: no build, test run or browser session.

| Check | Result | Evidence |
|---|---|---|
| Value is a random UUID only | ✅ Pass | `getAnonymousId()`, `frontend/lib/analytics.ts:111-124`, stores only `generateUUID()` output |
| Cryptographic generator | ⚠️ Pass with note | `crypto.randomUUID()` (`analytics.ts:95-96`); falls back to `Math.random()` (`analytics.ts:99-103`). Acceptable for a non-secret ID, but the fallback is not cryptographically random and is not documented in the spec |
| Written only after consent and DNT | ✅ Pass | `track()` returns at `hasAnalyticsConsent()` (`analytics.ts:391`) and `isDoNotTrackEnabled()` (`analytics.ts:398`) before `getAnonymousId()` (`analytics.ts:407`) |
| Deleted on reject or withdraw | ✅ Pass | `purgeAnalyticsIdentifiers()` (`frontend/lib/analytics-consent.ts:151-163`) removes every `ANALYTICS_ID_KEYS` entry from both stores |
| Read value validated | ❌ Fail | Any non-empty string already in the key is reused as-is (`analytics.ts:114-118`). A hand-edited or injected value flows straight into every event payload. Validate against a UUID pattern and re-mint on mismatch |
| Retention / maximum lifetime | ❌ Not satisfied | No expiry or staleness check; the ID persists until consent is withdrawn or storage is cleared. Owner decision needed: document a maximum lifetime (e.g. re-mint after N days) and state it in the privacy notice |
| Blocked storage degrades safely | ✅ Pass | `try`/`catch` returns `''` (`analytics.ts:120-123`). Dashboards should expect an `anonymous_id: ''` cohort |
| `sessionStorage` companions | ✅ Pass | `bridgelet_session_id` and `bridgelet_session_last_activity` hold a UUID and epoch ms (`frontend/lib/analytics-session.ts`) and are in `ANALYTICS_ID_KEYS` (`analytics-consent.ts:38-42`) |

**Outcome:** ship-blocking items are the two failures. Fix the read-path validation before shipping; the retention decision needs an owner and a documented answer before shipping.

## Other localStorage Usage Inventory
- [ ] Document and verify all non-wallet localStorage usage in the frontend:
  - [ ] `bridgelet-theme`: Stores theme preference ('light'/'dark') in `frontend/components/theme-provider.tsx` and `frontend/app/layout.tsx`, confirm this only stores theme selection, no sensitive data
  - [ ] `bridgelet_anonymous_id`: Analytics identity UUID in `frontend/lib/analytics.ts`, see the section above
  - [ ] `bridgelet_analytics_consent`: Consent decision (`granted` / `denied`) in `frontend/lib/analytics-consent.ts`, confirm it stores only the decision and never an identifier
  - [ ] `bridgelet_claim_links`: Up to 100 remembered claim URLs keyed by account ID in `frontend/lib/claim-links.ts`, written from `frontend/components/send-form/steps/confirm-step.tsx`. Claim URLs carry the claim token, which is a bearer credential; confirm this persistence is intentional, has a retention limit, and is documented
- [ ] Scan entire frontend codebase to ensure no other localStorage keys are being used beyond the ones documented here
- [ ] Verify all localStorage usage is intentional and necessary for application functionality
- [ ] Confirm no third-party libraries are writing unexpected data to localStorage that hasn't been accounted for

## Maintenance & Preventative Checks
- [ ] **This checklist must be re-run after any change to `persistWallet()`'s stored shape or any modification to what data is persisted to localStorage**
- [ ] Before merging any PR that modifies localStorage usage, complete this full checklist to confirm no sensitive data is exposed
- [ ] Add this checklist to PR review requirements for any frontend changes that touch wallet persistence or localStorage access
- [ ] Regularly (quarterly) re-run this full checklist to scan for new localStorage usage that may have been added

## Security Validation
- [ ] Confirm that no localStorage entries contain any PII (Personally Identifiable Information) beyond what's strictly necessary
- [ ] Verify that all localStorage data is properly cleared when a user logs out/disconnects their wallet
- [ ] Confirm that the application never stores sensitive cryptographic material (private keys, seed phrases, mnemonics) in localStorage, sessionStorage, or any client-side persistent storage