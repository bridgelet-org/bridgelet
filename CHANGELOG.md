# Changelog

All notable changes to Bridgelet will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Release process:** changelog entries are generated automatically from
> conventional commits on release (`npm run release`, via release-it +
> `@release-it/conventional-changelog`). Manual edits are an explicit override
> of the generated output: see the Releases section of CONTRIBUTING.md.

## [Unreleased]

### Added
- Analytics instrumentation, recorded here after the fact: the web app tracks events from `docs/analytics-spec.md` for the homepage, send form, payment, sharing, dashboard and claim flows, plus errors and retries, behind a consent and Do Not Track gate
- Mobile analytics tracker posting to Plausible, with `Screen Viewed` tracking
- `analytics_spec_version` on every analytics payload and a changelog table in the spec (spec 1.1)
- Integrator usage (for example webhook subscriptions) documented as out of scope for the analytics spec
- Cross-repo compatibility matrix (`docs/compatibility.md`, `compatibility.json`) documenting which frontend releases are verified against which `bridgelet-sdk` / `bridgelet-core` versions, a `compatibility.yml` CI job that checks out the pinned `bridgelet-sdk` commit and fails the build if its live OpenAPI spec no longer has an endpoint or field the frontend's API client depends on (`scripts/check-sdk-contract.mjs`), and a `release-it` `before:git:release` hook (`scripts/check-compatibility-doc.mjs`) that blocks tagging a release until the matrix has been updated
- Playwright E2E suite for the reference UI (`frontend/playwright.config.ts`, `frontend/e2e/`) targeting `localhost:3000`, with `test:e2e` / `test:e2e:ui` scripts and Frontend CI running E2E against the built Next.js app
- Initial MVP implementation of Bridgelet for ephemeral Stellar accounts
- **bridgelet-core**: Soroban smart contracts for on-chain account restrictions, sweep logic, and event emission ([bridgelet-core](https://github.com/bridgelet-org/bridgelet-core))
- **bridgelet-sdk**: NestJS backend SDK for account lifecycle management, claim authentication, and webhook system ([bridgelet-sdk](https://github.com/bridgelet-org/bridgelet-sdk))
- Ephemeral account creation with programmable restrictions (funding source, amount, asset, expiration)
- Single inbound payment acceptance per account with validation
- Automatic fund sweep to permanent wallets upon successful claim redemption
- Time-based account expiration with automatic fund recovery to sender
- On-chain event monitoring and emission for all state changes (AccountCreated, PaymentReceived, SweepExecuted, AccountExpired)
- REST API endpoints for account creation, retrieval, claim redemption, and webhook subscriptions
- Database schema for accounts, claims, and webhooks with PostgreSQL
- Comprehensive documentation including architecture overview, security model, integration guide, and use cases
- Testing requirements and deployment specifications for MVP

### Changed

### Deprecated

### Removed

### Fixed

### Security

- Added `docs/security-model.mdx`, re-authored security model in MDX with threat model table (15 threats, mitigations, and statuses) and explicit MVP stub callouts for stub sweep auth, missing encryption at rest, demo-only claim page, and absent CSP enforcement
- Built full demo mode flag (?demo=true) for the reference UI running against MSW mocks 
