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
A static review of the implementation against the section above. Focused regression tests were added for stored-ID validation, consent gating, and session expiry; local test runners are unavailable, and no build or dependency installation was performed.

| Check | Result | Evidence |
|---|---|---|
| Value is a random UUID only | ✅ Pass | `getAnonymousId()` validates any stored value against UUID v4 format and replaces invalid values before dispatch |
| Generator | ⚠️ Pass with note | `crypto.randomUUID()` is preferred; older runtimes use the documented `Math.random()` UUID v4 fallback. It is a correlation ID, not an authentication secret. |
| Written only after consent and DNT | ✅ Pass | `track()` gates dispatch, and both ID getters plus `hasAnonymousId()` also enforce consent and DNT before storage access |
| Deleted on reject or withdraw | ✅ Pass | `purgeAnalyticsIdentifiers()` (`frontend/lib/analytics-consent.ts:151-163`) removes every `ANALYTICS_ID_KEYS` entry from both stores |
| Read value validated | ✅ Pass | `getAnonymousId()` and `getSessionId()` replace values that do not match UUID v4 format |
| Retention / maximum lifetime | ❌ Not satisfied | No expiry or staleness check; the ID persists until consent is withdrawn or storage is cleared. Owner decision needed: document a maximum lifetime (e.g. re-mint after N days) and state it in the privacy notice |
| Blocked storage degrades safely | ✅ Pass | `try`/`catch` returns `''` (`analytics.ts:120-123`). Dashboards should expect an `anonymous_id: ''` cohort |
| `sessionStorage` companions | ✅ Pass | `bridgelet_session_id` and `bridgelet_session_last_activity` hold a UUID and epoch ms (`frontend/lib/analytics-session.ts`); the inactivity helper is wired into `getSessionId()` and both keys are in the consent purge list |

**Outcome:** the code-level read-validation and consent/DNT access gaps are addressed. The retention decision remains a ship blocker and needs an owner-approved maximum lifetime documented here and in the privacy notice before shipping.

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