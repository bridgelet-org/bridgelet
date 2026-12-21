# Bridgelet Analytics & Product Event Tracking Specification

**Version:** 1.2
**Status:** Draft
**Created:** March 2026
**Based On:** `bridgelet-frd-ui-ux.md`, `ROADMAP.md`, `FRONTEND_TECHNICAL_SPEC.md`

> **Implementation status:** Implementation compliance has **not** been verified. Treat this document as the intended design for Bridgelet's analytics instrumentation, not as a source of truth.

---

## Spec Changelog

Events carry `analytics_spec_version` (section 3.1). Interpret historical data against the matching entry. Bump the version here and in `ANALYTICS_SPEC_VERSION` (`packages/analytics`) whenever an event or payload changes.

| Version | Changes |
|---------|---------|
| 1.2 | Added the canonical `User Logged In` event for account authentication. |
| 1.1 | Added `analytics_spec_version` to the base payload. |
| 1.0 | Initial specification. Events recorded without `analytics_spec_version` belong to this version. |

---

## Table of Contents

1. [Overview](#1-overview)
2. [Event Naming Conventions](#2-event-naming-conventions)
3. [Standard Payload Structure](#3-standard-payload-structure)
4. [Sender Journey Events](#4-sender-journey-events)
5. [Recipient Journey Events](#5-recipient-journey-events)
6. [Error & Edge Case Events](#6-error--edge-case-events)
7. [Conversion Funnel Definitions](#7-conversion-funnel-definitions)
8. [Business Metrics & KPI Definitions](#8-business-metrics--kpi-definitions)
9. [Implementation Notes](#9-implementation-notes) (see §9.7 for where KPIs are computed)

---

## 1. Overview

This document defines the analytics and product event tracking specification for Bridgelet, a crypto onboarding solution that allows senders to create claimable crypto links for recipients who do not yet have wallets.

The purpose of this spec is to:
- Define every trackable user interaction across both journeys
- Establish a consistent naming and payload convention
- Provide funnel definitions for measuring conversion
- Define business KPIs and how they are derived

> **Scope:** This document defines *what* to track and *how to structure it*. It does not implement any tracking code.

### Two Core User Journeys

| Journey | Actor | Goal |
|---------|-------|------|
| **Sender Journey** | Alice (crypto-literate) | Create a claimable payment link |
| **Recipient Journey** | Bob (crypto-novice) | Claim crypto sent to them |

### Out of Scope: Integrator Usage

This spec covers end-user journeys only. Actions taken by integrators through the bridgelet-sdk REST API, such as creating, listing, updating or deleting a webhook subscription (`POST`, `GET`, `PUT` and `DELETE` on `/webhooks`), have no events here. This is a deliberate omission, not an oversight.

Reasons:
- Every event in this spec is a product event raised in a browser session. The base payload in section 3.1 assumes browser context (`anonymous_id` in `localStorage`, `user_agent`, `device_type`, `referrer`), and section 9.5 relies on the browser Do Not Track header. An integrator calling the API from a backend has none of that.
- The webhook endpoints are authenticated, rate-limited, server-to-server calls. Their usage is already observable from backend request logs.

If integrator usage analytics later become a product goal, extend this spec rather than reusing the end-user events:
- Add an `integrator` value to the `journey` table in section 2.3 and a third row to the journey table above.
- Define the events as server-side only, named under the section 2.1 rules, with a server-side base payload that drops the browser fields.
- Keep secrets out of payloads. A webhook's signing `secret` must never be recorded, and the target `url` should be left out or reduced to its host.

---

## 2. Event Naming Conventions

### 2.1 Format

Events use the **`Noun Verb`** pattern in **Title Case**, where:
- **Noun** = the object being acted on (e.g., `Payment`, `Claim`, `Wallet`)
- **Verb** = past tense of the action (e.g., `Created`, `Opened`, `Failed`)

```
<Noun> <Past-Tense Verb>
```

**Examples:**
```
Payment Created
Claim Link Copied
Wallet Connected
Claim Succeeded
```

### 2.2 Rules

| Rule | Good | Bad |
|------|------|-----|
| Title Case for event names | `Claim Link Shared` | `claim_link_shared`, `claimLinkShared` |
| Past tense verbs only | `Payment Created` | `Create Payment`, `Payment Create` |
| snake_case for all property keys | `asset_type` | `assetType`, `AssetType` |
| No abbreviations in event names | `Wallet Address Entered` | `Wallet Addr Entered` |
| Prefix error events with `Error` noun | `Error Displayed` | `show_error`, `ErrorShown` |

### 2.3 Namespacing by Journey

While event names do not require journey prefixes, the `journey` property in every payload identifies which flow the event belongs to. This keeps event names readable while preserving filterability.

| `journey` value | Description |
|-----------------|-------------|
| `sender` | Events from the sender (Alice) flow |
| `recipient` | Events from the recipient (Bob) flow |
| `shared` | Events that can occur in either flow |

### 2.4 Event-Name Type & Drift Guard

Every ``#### `Event Name` `` heading in this document (§3.2 and §4–6) is mirrored as a string literal in `ANALYTICS_EVENT_NAMES` in `packages/analytics/src/index.ts`, which exports the TypeScript union `AnalyticsEventName`. The web client's event type (`ClaimEvent` in `frontend/lib/analytics.ts`) is that union, so `track()` rejects any name that is not in it.

Two checks keep the names in step:

1. **Spec ↔ union (CI):** `.github/workflows/analytics-spec-diff.yml` diffs the headings in this document against `ANALYTICS_EVENT_NAMES` and fails on any difference. It also fails if a `track('…')` call in `frontend/` or `mobile/` uses a name that is not in the union.
2. **Union ↔ payload map (`tsc`):** `frontend/lib/analytics.ts` asserts at compile time that `ClaimEventPayloadMap` has exactly one entry per `AnalyticsEventName`, with none missing and none extra.

To add, rename or remove an event, change this document, `ANALYTICS_EVENT_NAMES` and `ClaimEventPayloadMap` in the same pull request.

---

## 3. Standard Payload Structure

Every event includes a **base payload** of common properties. Event-specific properties are added on top.

### 3.1 Base Payload

```jsonc
{
  // Identity
  "anonymous_id": "string",         // Client-generated UUID, persisted in localStorage
  "session_id": "string",           // UUID, reset per browser session

  // Context
  "journey": "sender | recipient | shared",
  "timestamp": "ISO 8601 string",   // e.g. "2026-03-15T10:23:45.123Z"
  "platform": "web | ios | android",
  "network": "testnet | mainnet",

  // Device & Environment
  "user_agent": "string",
  "device_type": "mobile | tablet | desktop",
  "referrer": "string | null",      // URL of the referring page or null

  // Versions
  "app_version": "string",          // e.g. "1.0.0"
  "analytics_spec_version": "string" // version of this document, e.g. "1.2"
}
```

> **Platform note:** Use `web`, `ios`, or `android` for `platform`. Native apps may use an empty `user_agent` and must report `device_type` as `mobile`.
>
> **Privacy note:** No PII (name, email, phone) should ever appear in an analytics payload. Wallet addresses are pseudonymous: include them only where explicitly specified below. Recipient wallet addresses must never be logged in sender-journey events.

Mobile apps use the same canonical Title-Case event names as the web catalog
and include `platform: "ios"` or `platform: "android"` in the base payload;
web events use `platform: "web"`. Mobile emits only events relevant to its
flows. `Screen Viewed` is a mobile UI event, while failures use the shared
`Claim Failed` event name (not a snake_case alias).

### 3.2 Mobile App Events

#### `Screen Viewed`

Fired when a screen is shown in the mobile app.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `screen` | string | Stable identifier for the screen |

> **Implementation status:** The mobile tracker accepts only canonical events in this catalog; the legacy `auth_login` name is not accepted. Production events are posted to Plausible by `mobile/services/analytics/index.ts` when `EXPO_PUBLIC_PLAUSIBLE_DOMAIN` is configured, with `platform` set to `ios` or `android`. The app currently has no account-login flow or call site for `User Logged In`.

#### `User Logged In`

Fired after a user successfully logs in to an account. Do not use this event for local biometric or PIN authorization of a sensitive action.

The base payload is sufficient; no event-specific properties are defined.

#### `Notification Opened`

Fired when an unread notification is marked as read in the mobile app.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `notification_id` | string | Identifier only; never the title or body |

#### `Notification Badge Cleared`

Fired when all unread notifications are cleared at once.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `cleared_count` | number | Unread notifications cleared |

#### `Language Detected`

Fired when the mobile app auto-detects the language of typed text.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `language` | string | Language code; never the text itself |
| `confidence` | number | 0 to 1 |

#### `Language Overridden`

Fired when the user picks a language manually.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `from_language` | string | Detected code, or `"unknown"` |
| `to_language` | string | Chosen code |

> **Reachability:** these four calls are wired into the store and hook, but the notifications screen is empty and `LanguageInput` is not used by any screen, so no user triggers them yet. A "notification received" event needs push delivery, which does not exist.

#### Mobile claim entry

The mobile claim screen emits `Claim Page Opened` after a successful token lookup (web fires it before verification), with `entry_channel: "unknown"` and `entry_method`: `"paste"` or `"manual"`. There is no QR scanner in the mobile app (QR codes are only generated, in `ShareSheet`). When one is added, send `entry_method: "qr_scan"`.

### 3.3 Conditional Properties

These properties are included only where relevant and marked `(if available)` in event tables:

| Property | Type | Description |
|----------|------|-------------|
| `claim_id` | string | Unique ID for the claim/payment |
| `asset_type` | string | `"XLM"`, `"USDC"`, etc. |
| `amount_usd_equiv` | number | USD equivalent at time of event |
| `expiry_days` | number | `1`, `7`, `30`, `90`, or `null` (never) |
| `error_code` | string | Machine-readable error identifier |
| `error_type` | string | Category of error (see §6) |

---

## 4. Sender Journey Events

Events are listed in chronological order through the sender flow.

### 4.1 Homepage / Entry

---

#### `Page Viewed`

Fired when the Bridgelet homepage loads on web or a top-level screen is shown in a native app.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"`, `"recipient"`, or `"shared"` |
| `page` | string | `"homepage"` on web; the screen name on mobile |
| `entry_source` | string | `"direct"`, `"referral"`, `"shared_link"`, `"unknown"`; native apps use `"unknown"` when unavailable |

---

### 4.2 Create Claim Form

---

#### `Send Form Viewed`

Fired when the Create Claim form is rendered.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |

---

#### `Send Form Started`

Fired on the sender's first interaction with any field in the Create Claim form.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `first_field` | string | The field first interacted with: `"amount"`, `"asset"`, `"recipient_name"`, `"message"`, `"expiration"` |

---

#### `Send Form Field Changed`

Fired when the sender changes a field value and moves focus away (blur). Not fired on every keystroke.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `field_name` | string | `"amount"`, `"asset"`, `"expiration"`, `"recipient_name"`, `"message"` |
| `asset_type` | string | Current asset selection at time of change (if field is `"asset"`) |
| `expiry_days` | number \| null | Set value (if field is `"expiration"`) |

---

#### `Send Form Completed`

Fired when the sender clicks "Continue" and the form passes client-side validation.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `asset_type` | string | Selected asset |
| `expiry_days` | number \| null | Selected expiration |
| `has_recipient_name` | boolean | Whether the optional recipient name was provided |
| `has_message` | boolean | Whether the optional message was provided |

---

### 4.3 Payment Confirmation

---

#### `Payment Confirmation Viewed`

Fired when the Confirm Payment screen is rendered.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `asset_type` | string | Asset to be sent |
| `expiry_days` | number \| null | |

---

#### `Wallet Connected`

Fired when the sender successfully connects their wallet.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `wallet_type` | string | Name of the wallet provider (e.g., `"Freighter"`, `"Albedo"`, `"xBull"`) |
| `wallet_provider` | string | Closed set: `"freighter"`, `"lobstr"`, `"generated"`. Group by this to compare providers |

---

#### `Wallet Connection Failed`

Fired when wallet connection is attempted but fails.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `wallet_type` | string | Attempted wallet provider |
| `wallet_provider` | string | Closed set as for `Wallet Connected` |
| `error_code` | string | Provider error code or `"unknown"` |

---

#### `Payment Confirmed`

> ⚠️ **NAMING TRAP — READ BEFORE USING THIS EVENT.** Despite its name, `Payment Confirmed` does **not** mean a payment was confirmed on-chain. It fires the instant the sender signs the "Confirm & Pay" transaction, *before* the blockchain confirms anything. A sender can sign and then have the transaction fail, which produces `Payment Confirmed` with **no** `Payment Created`. This event is **intent-only** and must **never** be counted as a successful payment. Use `Payment Created` as the definitive "payment exists" signal (see the confirmation-signal table in §9.2). The name is intentionally **not** changed: renaming it would break shipped telemetry and the spec-vs-code drift check in `.github/workflows/analytics-spec-diff.yml`. See "Dashboard interpretation of `Payment Confirmed`" in §7.4.

Fired when the sender clicks "Confirm & Pay" and signs the transaction. This indicates user intent; it fires *before* blockchain confirmation.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `asset_type` | string | |
| `expiry_days` | number \| null | |
| `wallet_type` | string | |

---

#### `Payment Created`

Fired when the funding transaction is confirmed on-chain, the claim ID is returned, and the funded account is initialized and persisted. This is the definitive "payment exists" event; a signed transaction or accepted create request is not sufficient. Its backend counterpart is the `account.created` webhook, emitted after account initialization and persistence.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | Unique identifier for this payment |
| `asset_type` | string | |
| `expiry_days` | number \| null | |
| `confirmation_time_ms` | number | Time in milliseconds from `Payment Confirmed` to `Payment Created` |

---

#### `Payment Creation Failed`

Fired when the blockchain transaction fails after the sender signed.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `asset_type` | string | |
| `error_code` | string | Stellar error code or `"unknown"` |

---

### 4.4 Payment Success & Sharing

---

#### `Payment Success Viewed`

Fired when the success screen (with claim link) is rendered.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | |
| `asset_type` | string | |

---

#### `Claim Link Copied`

Fired when the sender copies the claim link to clipboard.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | |
| `copy_location` | string | `"success_screen"`, `"dashboard_detail"`, `"send_history_recovery"` |

When a sender copies a claim link recovered from the browser's sent-payment history, use `"send_history_recovery"`. This is still a `Claim Link Copied` event; do not emit a second copy event for the recovery flow.

---

#### `Claim Link Shared`

Fired when the sender uses a share button (SMS, Email, WhatsApp, QR).

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | |
| `share_method` | string | `"sms"`, `"email"`, `"whatsapp"`, `"qr_code"`. **Required.** |

`share_method` is the channel dimension for the Share Method Distribution KPI (§8.2). Clipboard copies are not a `Claim Link Shared` method: they fire `Claim Link Copied` (§4.4), and §8.2 counts them as `copy_only`. In code the allowed values are the `ShareMethod` type in `frontend/lib/analytics.ts`, and `share_method` is a required field of the `Claim Link Shared` payload type, so a call that leaves it out does not compile. Adding a new channel (for example a native share sheet or another social platform) means adding a value here, to `ShareMethod`, and to the §8.2 formula.

---

### 4.5 Sender Dashboard

---

#### `Claim Link Recovery Viewed`

Fired when the sent-payment history displays a claim link remembered in this browser, so the sender can recover a link after leaving the payment success screen. Fire once per claim per history-page view when the link is displayed; do not fire for payments without a remembered link.

This event measures use of the claim-link recovery UI, not access to a wallet recovery phrase, private key, or other secret. Never include the claim URL or other secret recovery material in the payload.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | Identifier from the payment record whose remembered link is displayed |
| `recovery_location` | string | `"send_history"` |

---

**Recovery coverage.** The only recovery information a sender can view or copy in the frontend is the remembered claim link: viewing it is this event, and copying it is `Claim Link Copied` with `copy_location: "send_history_recovery"`. The frontend shows no recovery phrase or private key, so there is nothing else to track.

---

#### `Dashboard Viewed`

Fired when the sender's payment dashboard is loaded.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `total_payments` | number | Total number of payments visible to the sender |
| `active_filter` | string | Filter active on load. Same closed set as `Dashboard Filter Applied.filter` (see below) |

---

#### `Dashboard Filter Applied`

Fired when the sender selects a different status filter on the dashboard. It does not fire on the initial dashboard load (that state is reported by `Dashboard Viewed.active_filter`) or when the sender re-selects the filter that is already active.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `filter` | string | **Closed set:** exactly one of `"all"`, `"unclaimed"`, `"claimed"`, `"expired"` (see below) |

**`filter` values (closed set)**

| `filter` value | Dashboard label | Payments shown |
|----------------|-----------------|----------------|
| `all` | All | Every payment, no status restriction |
| `unclaimed` | Unclaimed | Payments the recipient has not claimed and that have not expired |
| `claimed` | Claimed | Payments the recipient has claimed |
| `expired` | Expired | Payments past their expiry (the state in which the sender can reclaim funds) |

The four values and labels come from the Sender Dashboard screen in `bridgelet-frd-ui-ux.md`.

**Rules for `filter` and `active_filter`**

- The set is closed. Any other value is an implementation bug, not a new category.
- Send the lowercase enum value, never the display label and never user-entered text, so usage can be aggregated with a plain group-by.
- Status is the only dashboard filter dimension the FRD defines. There is no date-range or asset-type filter today, so no open-ended filter value exists.
- If another filter dimension is added later (for example date range or asset type), do not widen `filter`. Give the new dimension its own property and document here, in the same change that adds the feature, either its closed set of values or, if it is open-ended (such as a free date range), that it is open-ended and how it is bucketed for aggregation.
- Backend lifecycle statuses map onto the buckets with one fixed mapping, in `frontend/lib/dashboard-filter.ts`, so a payment is never counted under two filters:

| Backend status | Bucket |
|----------------|--------|
| `initializing`, `pending_payment`, `pending_claim`, `claiming` | `unclaimed` |
| `claimed`, `partial_sweep` | `claimed` |
| `expired` | `expired` |
| `failed` | none (listed only under `all`) |

---

#### `Payment Details Viewed`

Fired when the sender opens the detail view for a specific payment **and** that view has rendered the details of a payment the sender owns.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | Identifier of the payment, taken from the loaded payment record (the backend account id), never copied from the URL |
| `claim_status` | string | `"unclaimed"`, `"claimed"`, `"expired"` |

**Firing rule: own payments only**

- Fire only after the payment record has been loaded and displayed to the sender it belongs to. The event means "a sender looked at one of their own payments".
- Do not fire for attempted access. A payment ID that does not exist, belongs to another sender, is rejected by the backend, or fails to load must not produce this event. Those cases render an error state and are reported through `Error Displayed` (section 6) with `claim_id` set to `null`.
- Never copy an unvalidated ID from the URL into any analytics property. It is attacker-controlled input, and for a payment the sender does not own it is not a payment they have viewed.

**Why attempted access is excluded**

- Counting probes as views would inflate the number of senders inspecting their payments and distort anything derived from it.
- Client-side analytics is not a security control: events can be forged or dropped, and all events are suppressed when Do Not Track is set (section 9.5). Detecting enumeration of payment-detail URLs therefore belongs on the backend (request logs, rate limiting, ownership checks), not in this event.
- The sender API should answer "not found" and "not yours" identically so the response itself does not reveal which IDs exist. That is a backend security requirement tracked in `docs/security-model.mdx`, not part of this analytics spec.
- If the product later wants a signal for denied attempts, add it as a separate server-side event under the naming rules in section 2, not as a variant of this event.

> **Implementation status:** The sender dashboard and its detail view are not built in the frontend yet. Today this event is emitted from the payment confirmation step shown right after a payment is created (`frontend/components/send-form/steps/confirm-step.tsx`, always with `claim_status: "unclaimed"`). That is consistent with the rule above, since it shows the sender their own just-created payment. See `docs/analytics-server-vs-client-decision.md`.

---

#### `Payment Cancelled`

Fired when the sender cancels an unclaimed payment.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | |
| `asset_type` | string | |
| `time_since_creation_hours` | number | Hours elapsed since the payment was created |

---

#### `Funds Reclaimed`

Fired when the sender successfully reclaims expired funds.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` |
| `claim_id` | string | |
| `asset_type` | string | |
| `days_expired` | number | Days the claim was expired before reclaim; `0` for a cancelled payment |
| `reclaim_reason` | string | `"expired"` (nobody claimed in time) or `"cancelled"` (the sender cancelled first). Required once reclaim is built; no UI emits this event yet |

---

## 5. Recipient Journey Events

Events are listed in chronological order through the recipient claim flow.

### 5.1 Claim Landing Page

---

#### `Claim Page Opened`

Fired immediately when a recipient opens a claim link. Fires before token verification.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | Extracted from URL token |
| `entry_channel` | string | Best-guess referral channel: `"sms"`, `"email"`, `"whatsapp"`, `"direct"`, `"unknown"` |
| `is_returning_visit` | boolean | `true` when this browser already had an `anonymous_id` before this page open |

**Repeat opens are not deduplicated.** A refresh or a second open in the same session emits the event again. Funnels and `entry_channel` breakdowns must count distinct `claim_id` values, not raw events. (React StrictMode's double mount affects development builds only.)

**Reading `is_returning_visit`.** It describes the browser, not the link: someone who used Bridgelet before for another claim is also `true`. It cannot recognise the same person on another device, and it is `false` again after consent is withdrawn, which deletes the identifier.

---

#### `Claim Verified`

Fired when the backend confirms the claim token is valid and the funds are available.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | Backend `accountId` from the verify response (see mapping below) |
| `asset_type` | string | Derived from the verify response `asset` (see mapping below) |
| `expiry_days_remaining` | number | Days until expiration at time of opening, derived from the response `expiresAt` |
| `verification_time_ms` | number | Time taken for backend verification, measured by the emitter (not returned by the backend) |

**Correspondence with the backend**

This event corresponds to an HTTP 200 from bridgelet-sdk `POST /claims/verify`, which `ClaimsController` hands to `TokenVerificationProvider.verifyClaimToken`. That provider throws for every non-success case, so a 200 always carries `valid: true`. There is no "verified but invalid" outcome, and `Claim Verified` never fires for a rejection.

The 200 body (`ClaimVerificationResponseDto`) has five fields. Build the payload from them rather than re-deriving values elsewhere:

| Response field | Used for |
|----------------|----------|
| `valid` | Always `true` on a 200. Not emitted. |
| `accountId` | `claim_id`. It is the same identifier `Payment Created` uses on the sender side, so the two sides of one claim can be matched (section 9.3). |
| `amount` | Not part of this event. |
| `asset` | `asset_type`. The backend returns an identifier, either `"native"` or `"CODE:ISSUER"`. Take the part before the colon and map `native` to `XLM` (for example `"USDC:G..."` becomes `"USDC"`). |
| `expiresAt` | `expiry_days_remaining`, computed from this timestamp at event time. The backend does not return a remaining-days value. |

`verification_time_ms` is not in the response. Measured in the browser it is the full request round trip, including network latency. Measured on the server it is handler time only. The two are not comparable, so do not mix them in one metric.

**Rejections (no `Claim Verified`)**

Failure detail is not in a response body. The backend signals it through the HTTP status and an exception message, which map onto the `error_type` values in section 6 as follows:

| Backend outcome | HTTP status | Message | `error_type` |
|-----------------|-------------|---------|--------------|
| Token malformed, bad signature, or wrong token type | 401 | `Invalid token signature`, `Invalid token type` | `invalid_token` |
| No account matches the token | 401 | `Invalid claim token` | `invalid_token` |
| Token or account past its expiry | 401 | `Token has expired`, `Claim token has expired`, `Account has expired` | `expired_token` |
| Claim already redeemed | 409 | `Claim has already been redeemed` | `already_claimed` |
| Account initializing, awaiting payment, in a failed state, or in an unknown state | 400 | various | `unknown` (no dedicated value in section 6) |

Two consequences for implementers:

- The status code alone cannot separate `invalid_token` from `expired_token`: both are 401, and only the message differs. A client that maps every 401 to one outcome will misreport the other. The backend, which knows which branch it took, is the only place this can be classified exactly.
- The verify endpoint never returns 404. An unknown token is a 401, not "not found".

**Preferred source**

Section 9.2 already lists `Claim Verified` as server-side preferred. Emitting from the verify path (`TokenVerificationProvider`) gives exact classification of the rejections above and direct access to `accountId`, `asset` and `expiresAt`, instead of re-deriving them from a status code in the browser.

> **Implementation status:** Today the event is emitted client-side after `loadClaimView()` resolves, and recipient events use the URL token as `claim_id`, while sender events use `accountId`. Until that changes, the two sides cannot be joined on `claim_id` as section 9.3 intends. See `docs/analytics-server-vs-client-decision.md`.

---

#### `Claim CTA Clicked`

Fired when the recipient clicks "Claim Your Funds" on the landing page.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `asset_type` | string | |

---

### 5.2 Wallet Address Entry

---

#### `Wallet Address Screen Viewed`

Fired when the wallet address input screen is rendered.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `has_previous_address` | boolean | Whether a previously-used address was offered as a suggestion |

---

#### `Wallet Address Entered`

Fired when the recipient submits a wallet address and it passes client-side validation (length, prefix check).

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `used_previous_address` | boolean | Whether the recipient reused a previously suggested address |

> **Privacy:** The wallet address itself must NOT be included in this payload.

---

#### `Wallet Address Validation Failed`

Fired when the recipient submits an address that fails client-side validation.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `validation_error` | string | `"invalid_prefix"`, `"invalid_length"`, `"invalid_checksum"` |
| `attempt_number` | number | How many failed attempts on this screen |

---

### 5.3 Claim Confirmation & Processing

---

#### `Claim Confirmation Viewed`

Fired when the review/confirm claim screen is shown.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `asset_type` | string | |

---

#### `Claim Submitted`

Fired when the recipient clicks "Claim Now". Fires before the sweep is executed.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `asset_type` | string | |

---

#### `Claim Succeeded`

Fired when the sweep transaction is confirmed on-chain and the redemption succeeds. This is the primary conversion event for the recipient journey; submitting a claim, authorizing a sweep, or entering a partial-sweep state is not sufficient. Its backend counterpart is the `sweep.completed` webhook. A `sweep.partial` or `sweep.failed` webhook is not a successful claim.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `asset_type` | string | |
| `time_to_claim_hours` | number | Hours between `Payment Created` (sender) and `Claim Succeeded` (recipient) |
| `sweep_duration_ms` | number | Time in ms from `Claim Submitted` to on-chain confirmation |
| `entry_channel` | string | Same value recorded at `Claim Page Opened`, including the mobile-only `deep_link` / `qr_scan` values |

---

#### `Claim Failed`

Fired when the sweep fails after the recipient confirmed.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `asset_type` | string | |
| `error_code` | string | Stellar error code or `"unknown"` |
| `error_type` | string | `"network_error"`, `"token_expired"`, `"already_claimed"`, `"transaction_failed"`, `"unknown"` |
| `attempt_number` | number | How many times the recipient has tried on this claim |

> **Implementation status:** Mobile uses the canonical `Claim Failed` event in this catalog; the snake_case `claim_failed` name is not emitted. Mobile `Claim Failed` events are posted to Plausible by `mobile/services/analytics/index.ts` when `EXPO_PUBLIC_PLAUSIBLE_DOMAIN` is configured and include `platform: "ios"` or `platform: "android"`.

---

### 5.4 Post-Claim

---

#### `Claim Success Viewed`

Fired when the success screen is displayed after a successful sweep.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `asset_type` | string | |

---

#### `Sender Signup CTA Clicked`

Fired when a recipient clicks "Create your account →" on the success screen. Measures viral growth potential.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"recipient"` |
| `claim_id` | string | |
| `source` | string | `"claim_success_screen"` |

---

#### `Explorer Link Clicked`

Fired when a user (sender or recipient) clicks a Stellar Explorer transaction link.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` or `"recipient"` |
| `claim_id` | string | |
| `source_screen` | string | `"claim_success"`, `"payment_details"` |
| `tx_hash` | string (if available) | Hash of the transaction the link opens, for matching with on-chain data |
| `explorer` | string | `"stellar_expert"`. The web app links to stellar.expert on both networks; the `network` base property says which one |

---

## 6. Error & Edge Case Events

These events cover error states and special scenarios from the FRD.

---

#### `Error Displayed`

Fired whenever an error state screen or inline error is shown to the user.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` or `"recipient"` |
| `claim_id` | string \| null | If available |
| `error_type` | string | See table below |
| `error_code` | string | Machine-readable code or `"unknown"` |
| `source_screen` | string | Screen where the error appeared |

**Standard `error_type` values:**

| `error_type` | Trigger |
|---|---|
| `invalid_token` | Claim link is malformed or has no matching record |
| `expired_token` | Claim token is past its expiration date |
| `already_claimed` | Token is valid but funds were already swept |
| `invalid_wallet_address` | Wallet address fails validation |
| `transaction_failed` | Stellar transaction rejected |
| `network_unavailable` | Cannot reach Stellar network or Bridgelet API |
| `wallet_connection_failed` | Sender's wallet refused connection |
| `unknown` | Unclassified error |

---

#### `Retry Clicked`

Fired when a user clicks a "Try Again" or "Retry" button on an error screen.

| Property | Type | Value / Description |
|----------|------|---------------------|
| `journey` | string | `"sender"` or `"recipient"` |
| `claim_id` | string \| null | |
| `error_type` | string | Error type that triggered the retry prompt |
| `attempt_number` | number | Which retry attempt this is |

---

## 7. Conversion Funnel Definitions

### 7.1 Sender Activation Funnel

Measures how effectively the product converts a homepage visitor into a sender who creates a payment.

```
Page Viewed (homepage)
    ↓
Send Form Started
    ↓
Send Form Completed
    ↓
Wallet Connected
    ↓
Payment Confirmed        ← intent committed
    ↓
Payment Created          ← conversion complete
    ↓
Claim Link Shared        ← activation milestone
```

| Stage | Event | Drop-off Metric |
|-------|-------|----------------|
| 1 | `Page Viewed` | Baseline |
| 2 | `Send Form Started` | % of visitors who start the form |
| 3 | `Send Form Completed` | % of form starters who complete it |
| 4 | `Wallet Connected` | % who connect wallet on confirm screen |
| 5 | `Payment Confirmed` | % who sign the transaction |
| 6 | `Payment Created` | % confirmed → on-chain success |
| 7 | `Claim Link Shared` | % who actively share (vs. just copy) |

---

**Abandonment is measured by absence.** There is deliberately no abandonment or session-timeout event: closing a tab cannot be reported reliably. A sender abandoned the form when a `session_id` has `Send Form Started` and no later `Send Form Completed`. Dashboards should count this per `session_id` (sessions expire after 30 minutes of inactivity, section 9.3) and not read the missing event as a data gap.

---

### 7.2 Recipient Claim Funnel

Measures how effectively a claim link converts a recipient into a successful claimer.

```
Claim Page Opened
    ↓
Claim Verified           ← link is valid
    ↓
Claim CTA Clicked
    ↓
Wallet Address Entered
    ↓
Claim Submitted          ← intent committed
    ↓
Claim Succeeded          ← conversion complete
```

| Stage | Event | Drop-off Metric |
|-------|-------|----------------|
| 1 | `Claim Page Opened` | Baseline (all link opens) |
| 2 | `Claim Verified` | % of opens with valid, unexpired tokens |
| 3 | `Claim CTA Clicked` | % of verified claims where recipient clicks CTA |
| 4 | `Wallet Address Entered` | % who successfully enter a valid wallet address |
| 5 | `Claim Submitted` | % who reach final confirmation and submit |
| 6 | `Claim Succeeded` | % of submissions that result in a successful sweep |

---

### 7.3 Full End-to-End Funnel

The combined funnel for measuring the complete value chain.

```
Page Viewed (sender)
    ↓
Payment Created          (Sender Activation Funnel)
    ↓
Claim Page Opened        (Recipient receives link)
    ↓
Claim Succeeded          (Recipient Claim Funnel)
```

**End-to-end conversion rate** = `Claim Succeeded` ÷ `Page Viewed (homepage)`

---

### 7.4 Dashboard acceptance criteria: defining a successful payment

> **Normative.** A "successful payment" is defined by the presence of
> `Payment Created` for the `claim_id`. This definition is binding on every
> dashboard, BI model, and report built from these events. It exists to prevent
> double-counting and intent-as-success inflation (issue #1087).

| # | Acceptance criterion | Requirement |
|---|----------------------|-------------|
| 1 | Success event | A payment counts as successful **only** when a `Payment Created` event is present for that `claim_id`. `Payment Created` is the definitive "payment exists" event (§4.3). |
| 2 | Never count `Payment Confirmed` | `Payment Confirmed` records the sender signing the transaction — user intent *before* on-chain confirmation (§4.3). It must **never** be used as the success event, in any funnel, KPI, or dashboard tile. |
| 3 | No intent-only success | A `Payment Confirmed` that is not followed by a `Payment Created` (for example, a transaction that fails after signing) is intent only and must not be counted as a successful payment. |
| 4 | Signed-then-failed does not inflate | Payments that emit `Payment Confirmed` and then `Payment Creation Failed` (§4.3) must not inflate success metrics. They belong in a failure/drop-off bucket, never in the success count. |
| 5 | One payment, one success | Count distinct `claim_id` values that have a `Payment Created`. Do not count `Payment Confirmed` *and* `Payment Created` as two successes for the same `claim_id`; that double-counts a single payment (see §9.4 idempotence). |
| 6 | Funnel stage alignment | In the §7.1 sender funnel, "conversion complete" is stage 6 `Payment Created`, not stage 5 `Payment Confirmed`. Dashboards must use stage 6 as the conversion milestone. |

**Testable acceptance criteria for the dashboard/BI build:**

- Given a `claim_id` with `Payment Confirmed` but no `Payment Created`, the
  dashboard's "successful payments" count does **not** increase.
- Given a `claim_id` with `Payment Confirmed` and then `Payment Creation Failed`,
  the payment is reported as failed/dropped-off, not successful.
- Given a `claim_id` with both `Payment Confirmed` and `Payment Created`, the
  dashboard counts **one** successful payment, not two.
- Given a `claim_id` with `Payment Created` only (for example, a server-emitted
  event without a client `Payment Confirmed`), it is counted as one successful
  payment.
- The sender conversion KPI (§8.1 *Sender Activation Rate*) uses
  `Payment Created`, never `Payment Confirmed`, as its success signal.

No event is renamed by this rule. `Payment Confirmed` keeps its name and its
intent-only meaning; the rule constrains how dashboards derive success from it.
See `docs/analytics-webhook-signal-consistency.md` for the cross-repo meaning of
"confirmed" and the event↔webhook mapping.

---

## 8. Business Metrics & KPI Definitions

### 8.1 Core KPIs

> **Query definitions:** executable query shapes for each KPI below,
> their join keys, and per-KPI readiness status are maintained in
> `docs/analytics-kpi-definitions.md`.

---

#### Claim Conversion Rate (CCR)

The percentage of opened, valid claim links that result in a successful claim.

```
CCR = (Claim Succeeded events) / (Claim Verified events) × 100
```

**Target baseline (MVP):** Establish benchmark.
**Signals a problem when:** CCR drops significantly, indicating friction in the recipient flow.

---

#### Time to Claim (TTC)

The median time elapsed between a payment being created and it being successfully claimed.

```
TTC = median(Claim Succeeded.timestamp − Payment Created.timestamp)
      for all matched claim_id pairs
```

**Reported as:** Hours or days.
**Signals a problem when:** Median TTC increases, suggesting recipients are failing to complete the flow on first visit.

---

#### Expiry Rate

The percentage of created payments that expire without being claimed.

```
Expiry Rate = (payments with status "expired" and no Claim Succeeded)
              / (total Payment Created events)
              × 100
```

**Signals a problem when:** Expiry rate is high, suggesting the claim link is not reaching recipients effectively, or the recipient experience is too difficult.

---

#### Reclaim Rate

The percentage of expired payments where the sender actively reclaims funds.

```
Reclaim Rate = (Funds Reclaimed events)
               / (payments with "expired" status)
               × 100
```

**Signals a problem when:** Very low reclaim rates may indicate senders are unaware of expired claims or the reclaim UX is poor.

---

#### Sender Activation Rate

The percentage of homepage visitors who complete at least one payment.

```
Sender Activation Rate = (unique anonymous_ids with ≥1 Payment Created)
                         / (unique anonymous_ids with Page Viewed homepage)
                         × 100
```

---

### 8.2 Engagement Metrics

---

#### Share Method Distribution

Breakdown of how senders share claim links.

```
For each share_method in {sms, email, whatsapp, qr_code, copy_only}:
  % = (matching sharing actions)
      / (all Claim Link Copied and Claim Link Shared actions)
      × 100
```

For `copy_only`, count `Claim Link Copied` events. For `sms`, `email`, `whatsapp`, and `qr_code`, count `Claim Link Shared` events whose `share_method` matches the value. The `Claim Link Shared` payload's `share_method` is required; do not infer a channel from the event name or claim URL.

**Use:** Informs which sharing channels to prioritize in the UI and for integrations.

---

#### Recipient Entry Channel Distribution

Breakdown of channels through which recipients open claim links.

> **Readiness: blocked.** The web client emits `Claim Page Opened` with the
> documented `entry_channel` values, but this repository contains no query or
> dashboard that computes the distribution below. The event payload tests only
> verify emission; they do not verify the KPI against an event export. Do not
> report this KPI until an aggregation query or dashboard is implemented and
> its result has been checked against the event data.

```
For each entry_channel in {sms, email, whatsapp, direct, unknown, deep_link, qr_scan}:
  % = (Claim Page Opened events with entry_channel)
      / (total Claim Page Opened events)
      × 100
```

`deep_link` and `qr_scan` come only from the mobile app (§5.1). When reporting web and mobile together, show them as separate rows; do not fold `qr_scan` into `direct`. A QR code scanned with the phone's camera app on web is counted as `direct`, so `qr_scan` measures only the in-app scanner, not all QR usage.

**Use:** Cross-referenced against Claim Conversion Rate per channel to identify best-performing share channels.

---

#### Asset Distribution

Breakdown of assets used in payment creation.

> **Readiness: unverified.** The web client emits `Payment Created` with the
> `asset_type` code, and the exact aggregation query is maintained in
> `docs/analytics-kpi-definitions.md`. That query has not been run against a
> real event export, so the events and the query have not been checked against
> each other. Do not report this KPI until that export check is complete.

```
For each asset in {XLM, USDC, ...}:
  % = (Payment Created events with asset_type)
      / (total Payment Created events)
      × 100
```

---

#### Claim Failure Rate

Percentage of claim submissions that result in failure.

> **Readiness: blocked.** The web client emits both `Claim Failed` and `Claim
> Submitted`, but this repository contains no query or dashboard that implements
> the formula below. `docs/analytics-kpi-readiness-audit.md` also records that
> `Claim Failed` never fires for `already_claimed`, `token_expired` or `unknown`,
> and misses background-poll failures, so even a correct query would under-count
> the numerator. Do not report this KPI until those paths are instrumented, an
> aggregation query exists, and its result has been checked against an event
> export.

```
Claim Failure Rate = (Claim Failed events)
                     / (Claim Submitted events)
                     × 100
```

Broken down further by `error_type` to diagnose the leading causes.

---

#### Wallet Address Validation Failure Rate

Percentage of wallet address submissions that fail client-side validation.

> **Readiness: blocked.** The numerator event is emitted, but the §8.2
> denominator (`Wallet Address Screen Viewed`, described as `Wallet Address
> Entered` in the issue that requested this audit) is not implemented anywhere in
> the web client, and the numerator currently fires on invalid typing transitions
> rather than on submit. No query or dashboard can compute this ratio as
> specified. `docs/analytics-kpi-readiness-audit.md` records the required
> denominator decision and the recommended submit-time instrumentation. Do not
> report this KPI until both are resolved and the query has been checked against
> an event export.

```
Validation Failure Rate = (Wallet Address Validation Failed events)
                          / (Wallet Address Screen Viewed events)
                          × 100
```

**Signals a problem when:** High, indicating recipient confusion about Stellar address format.

---

#### Viral K-Factor (Recipient → Sender)

Measures the product's viral loop: how often a recipient becomes a sender.

```
K-Factor = (Sender Signup CTA Clicked events)
           / (Claim Succeeded events)
```

> **Note:** `Sender Signup CTA Clicked` measures intent only. True K-factor requires tracking
> whether the recipient later creates a payment (linkable via `anonymous_id` if the same browser is used).

---

### 8.3 Operational Metrics

These are lower-level metrics derived from event data to monitor system health alongside product health.

| Metric | Derived From | Purpose | Implementation status |
|--------|-------------|---------|-----------------------|
| Median payment confirmation time | `confirmation_time_ms` in `Payment Created` | Monitor Stellar network performance | Emitted by the sender confirmation step |
| Median sweep duration | `sweep_duration_ms` in `Claim Succeeded` | Monitor backend sweep service | Emitted when a claim includes a measured sweep duration |
| Wallet connection failure rate | `Wallet Connection Failed` / `Wallet Connected` + `Wallet Connection Failed` | Monitor wallet provider compatibility | Blocked: `Wallet Connected` has no production call site |
| Error rate by type | `Error Displayed` grouped by `error_type` | Detect spikes in specific failure modes | Emitted with the required `error_type` field |
| Network unavailability incidents | `Error Displayed` where `error_type = network_unavailable` | Proxy for Stellar network outages affecting users | Emitted from recipient load failures |

Implementation status describes event emission only. These metrics still require an aggregation query and an event-export check before they are reported as numbers.

---

## 9. Implementation Notes

> This section is guidance for the engineering team when the time comes to implement tracking. It does not constitute part of the spec definition.

### 9.1 Recommended Analytics Platforms

**Plausible is the selected and recommended analytics platform** for both web and
mobile. Both clients use Plausible's `/api/event` ingestion; do not add a
fallback to a second provider. Segment, PostHog, Mixpanel and Amplitude are not
selected for this implementation.

The mobile app sends events to Plausible's `/api/event` endpoint.
Production builds require `EXPO_PUBLIC_PLAUSIBLE_DOMAIN`;
`EXPO_PUBLIC_PLAUSIBLE_API_HOST` may be set for a self-hosted or proxied
endpoint and otherwise defaults to `https://plausible.io`.

Run `npm --prefix frontend run verify:analytics` to check the event catalog and
client payload tests locally. The suite uses a mocked `window.plausible` and
does not send events to the configured analytics service.

### 9.2 Client-Side vs. Server-Side

| Event | Recommended Source | Reason |
|-------|--------------------|--------|
| `Page Viewed`, UI interactions | Client-side | UI state is only known client-side |
| `Payment Created` | **Server-side preferred** | Authoritative confirmation from blockchain |
| `Claim Verified` | **Server-side preferred** | Authoritative token validation |
| `Claim Succeeded` | **Server-side preferred** | Authoritative sweep confirmation |
| `Claim Failed` | **Server-side preferred** | Authoritative error source |

Where server-side events are used, they should be enriched with client context (session ID, device type) passed from the frontend.

#### Confirmation signal consistency

The analytics and webhook surfaces must describe the same completed backend outcome for a claim:

| Analytics event | Corresponding webhook | Emit only when |
|-----------------|-----------------------|----------------|
| `Payment Created` | `account.created` | The funded account is initialized on-chain and persisted. A signed transaction or accepted request is only intent, represented by `Payment Confirmed`. |
| `Claim Succeeded` | `sweep.completed` | The redemption sweep succeeds and is confirmed on-chain. A submitted claim or partial sweep is not success; `sweep.partial` and `sweep.failed` must not produce `Claim Succeeded`. |

Use the stable claim/account identity to correlate both records. For `sweep.completed`, retain the webhook's transaction hash for reconciliation. The events should not disagree about whether the same payment is confirmed.

> **Tracked resolution:** the shared meaning of "confirmed", the rule that intent
> signals (`Payment Confirmed`, webhook delivery attempts) are never success, and
> the cross-repo follow-up owner/checklist are recorded in
> `docs/analytics-webhook-signal-consistency.md`. That document is the
> analytics-side counterpart to `bridgelet-sdk`'s
> `webhook-delivery-vs-chain-event-consistency.md`.

### 9.3 Anonymous Identity & Session

- `anonymous_id`: Generate a UUID v4 and persist to `localStorage` only after analytics consent is granted and Do Not Track has not opted out. Validate a stored value before reuse; use `crypto.randomUUID()` where available, with an RFC-4122 v4 `Math.random()` fallback for older runtimes. This is a correlation identifier, not an authentication secret. Use it as the primary identifier across sessions. Do not use cookies for this if avoidable.
- `session_id`: Generate a new UUID when a browser session starts (first page load, or after 30 minutes of inactivity). Store in `sessionStorage`.
- Validate a stored `session_id` as UUID v4 before reuse; replace invalid values.
- Match sender and recipient sides of the same claim via `claim_id`, not via user identity.
- Read or mint either identifier only after the consent and Do Not Track gates pass. Purge both identifiers on consent withdrawal, as described in §9.6.

> **Implementation note:** The session inactivity window advances when an analytics event is emitted. A visitor active on the page without emitting an analytics event for 30 minutes can receive a new `session_id` on their next event.

### 9.4 Event Deduplication

- `Payment Created` and `Claim Succeeded` must be idempotent at the analytics layer. If a server-side retry sends the same event twice (same `claim_id`), the analytics pipeline must deduplicate on `claim_id` for these events.
- Use a `message_id` or `event_id` UUID on every event payload to support deduplication.

### 9.4.1 Sampling under high load

No sampling is implemented today: every event that passes the consent and Do Not Track gates is sent. If volume ever forces sampling, apply these rules.

**Always 100%, never sampled** (they feed a KPI or funnel numerator or denominator in sections 7 and 8, or report failures):

- `Page Viewed`, `Send Form Started`, `Send Form Completed`, `Wallet Connected`, `Wallet Connection Failed`
- `Payment Confirmed`, `Payment Created`, `Payment Creation Failed`, `Claim Link Copied`, `Claim Link Shared`, `Funds Reclaimed`
- `Claim Page Opened`, `Claim Verified`, `Claim CTA Clicked`, `Wallet Address Screen Viewed`, `Wallet Address Entered`, `Wallet Address Validation Failed`, `Claim Submitted`, `Claim Succeeded`, `Claim Failed`, `Sender Signup CTA Clicked`
- `Error Displayed`

**Candidates for sampling** (not used by any KPI or funnel definition here): `Screen Viewed`, `Send Form Field Changed`, `Payment Confirmation Viewed`, `Claim Confirmation Viewed`, `Dashboard Filter Applied`, `Explorer Link Clicked`.

Sample by `anonymous_id`, not per event, so one visitor's journey is kept or dropped as a whole, and add a `sample_rate` property to sampled events so counts can be scaled back. An event that later becomes a KPI input moves to the 100% list in the same change.

### 9.5 Do Not Track

Respect browser-level `DNT` headers. If `DNT: 1`, suppress all analytics events. This is especially important for the recipient flow, where the user may not have any prior relationship with Bridgelet.

> **Implementation status:** Implemented in `frontend/lib/analytics.ts`. The shared `track()` path checks `isDoNotTrackEnabled()` before building the payload or generating identifiers, so a visitor who opts out emits no analytics event and gets no new stored tracking ID. Detection covers `navigator.doNotTrack`, `navigator.msDoNotTrack`, and `window.doNotTrack`, accepting both string and numeric `1` values. DNT is a supplementary signal only: §9.6 describes the prior-consent gate that is required in addition to it.

### 9.6 Prior consent gate (#1092)

#### Applicable requirements

Bridgelet is a wallet-connected product. A Stellar public key is pseudonymous personal data when it can be linked to an on-chain account (see `docs/localstorage-data-exposure-audit.md` item 10), and analytics payloads also carry a persistent `anonymous_id`, a `user_agent` fingerprint and a `claim_id` that authorises a sweep. This is personal-data processing, not anonymous telemetry.

- **GDPR:** processing needs a lawful basis; for optional product analytics the defensible basis is consent (Art. 6(1)(a)). Consent must be freely given, specific, informed and unambiguous, and must be as easy to withdraw as to give (Art. 7).
- **ePrivacy Directive Art. 5(3) / UK PECR:** storing or reading information on a visitor's device (`localStorage` identifiers) and loading a third-party analytics script needs prior consent unless strictly necessary. Analytics is not strictly necessary to send or claim a payment.
- **DNT is not consent.** A browser "Do Not Track" header is an opt-out signal, not an affirmative, informed decision, and is not recognised as a GDPR lawful basis. It therefore remains a second, independent gate in `track()` rather than a replacement for one.

Applying opt-in globally (not only to detected EU visitors) is the conservative choice: geolocation is unreliable, no PII is collected to decide jurisdiction, and the product works identically without analytics.

#### Implementation

- `frontend/lib/analytics-consent.ts` owns the decision (`unset` / `granted` / `denied`). The default is `unset`, which means tracking is **off**. The choice is stored in `localStorage` under `bridgelet_analytics_consent`, cached for the page session, mirrored across tabs via the `storage` event, and broadcast on `window` as `bridgelet:analytics-consent-change`.
- `track()` checks `hasAnalyticsConsent()` **first**, before DNT, deduplication, payload construction and `getAnonymousId()` / `getSessionId()`. No decision means no event and no identifier is minted.
- `frontend/components/analytics-consent-banner.tsx` asks on first contact with equally prominent Accept and Reject actions and a link to this document. `frontend/components/analytics-consent-settings.tsx` in the footer reopens the decision, so withdrawal is as easy as opting in.
- `frontend/components/plausible-script.tsx` injects the third-party script only after a grant; a later grant loads it without a reload.
- Rejecting or withdrawing purges `bridgelet_anonymous_id`, `bridgelet_session_id` and `bridgelet_session_last_activity`, so no durable join key survives an opt-out. An already-loaded provider script stops receiving events; it is not unloaded (typically done via an explicit user choice and a reload only if desired).

### 9.7 Where KPIs are computed

The formulas in §7 and §8 are **not computed anywhere in this repository.** There is no `queries/`, `dashboards/`, SQL, dbt or BI-tool directory in this repository. Here is what exists:

| Layer | Location | What it does |
|-------|----------|--------------|
| Event collection (web) | `frontend/components/plausible-script.tsx` + `track()` in `frontend/lib/analytics.ts` | Sends events to Plausible (`window.plausible`), after consent (§9.6). Domain/host come from `NEXT_PUBLIC_PLAUSIBLE_DOMAIN` / `NEXT_PUBLIC_PLAUSIBLE_API_HOST`. |
| Event collection (mobile) | `mobile/services/analytics/index.ts` | Posts to Plausible's `/api/event` (§9.1). Domain/host come from `EXPO_PUBLIC_PLAUSIBLE_DOMAIN` / `EXPO_PUBLIC_PLAUSIBLE_API_HOST`. |
| Event storage & dashboards | **Plausible, outside this repo** (`plausible.io` by default, or the self-hosted/proxied host in the env vars above) | Stores the raw events and shows Plausible's built-in custom-event and property breakdowns. Not version-controlled here: dashboards, goals and funnels configured in Plausible have no source in this repo. |
| Query definitions | `docs/analytics-kpi-definitions.md`, `docs/analytics/claim-funnels-and-kpis.md`, `docs/analytics/sender-kpis.md` | The exact events, join keys and SQL-style query for each KPI. These are **specifications, not running code**: none has been run against a real event export (see the readiness gate in `analytics-kpi-definitions.md`). |
| Formula helpers | `frontend/lib/analytics-kpis-claim.ts`, `frontend/lib/analytics-kpis-sender.ts` | Pure functions that take already-aggregated counts (CCR, TTC, funnel steps, expiry/reclaim/activation rates, share-method distribution). Nothing in the app imports them, and they have no data source. |

Consequences for readers:

- **Plausible is the only place event data lives.** Several KPIs cannot be computed in Plausible's UI. They need per-`claim_id` joins (TTC, Expiry Rate, CCR on matched claims), `count(DISTINCT message_id)` deduplication (§9.4), or medians. Those need a raw-event export (Plausible Stats API, or a self-hosted instance's ClickHouse store) feeding a warehouse or notebook. No such pipeline is version-controlled here.
- **Treat any KPI number that does not cite its query and source as unverified.** That includes a number read off a Plausible dashboard.
- **Wherever KPI computation is built** (warehouse queries, dbt models, a saved Plausible dashboard), commit it or link it from this section, so that each formula in §7–8 points to the implementation that computes it.

---

*Document version 1.0: Analytics & Product Event Tracking Specification for Bridgelet*
*Author: See git history*
