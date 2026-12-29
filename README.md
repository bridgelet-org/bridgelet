# Bridgelet

Hackathon: an AI agent pays an email address, and the recipient claims into a passkey wallet with no seed phrase.

- **Live frontend:** [bridgelet.vercel.app](https://bridgelet.vercel.app)
- **Live backend:** [bridgelet-sdk.onrender.com](https://bridgelet-sdk.onrender.com) (free tier, may take about a minute to wake)
- **How to run:** [`agent-mcp/AGENT.md`](./agent-mcp/AGENT.md)
- **Proof:** [`docs/hackathon-submission.md`](./docs/hackathon-submission.md) and the [reproducible-build doc](https://github.com/bridgelet-org/bridgelet-core/blob/main/docs/verified-build.md)

[![Frontend CI](https://github.com/bridgelet-org/bridgelet/actions/workflows/frontend-ci.yml/badge.svg)](https://github.com/bridgelet-org/bridgelet/actions/workflows/frontend-ci.yml)

**Ephemeral accounts for onboarding non-crypto users into Stellar**

## Overview

Bridgelet is an open-source infrastructure SDK that enables organizations to send payments to recipients who don't have crypto wallets yet. It creates secure, single-use Stellar accounts that automatically bridge recipients into permanent wallets when they claim funds.

Bridgelet reduces wallet friction in mass payment scenarios such as payroll, aid disbursements, airdrops, and remittances without requiring recipients to understand seed phrases or Stellar concepts upfront.

Bridgelet is designed as infrastructure, not an end-user wallet or disbursement platform. It can operate as a standalone or integrated with systems like the Stellar Disbursement Platform (SDP)

**The problem:** Mass payments (payroll, aid, airdrops) fail when recipients don't have wallets or understand seed phrases.

**The solution:** Create temporary accounts that recipients can claim without crypto knowledge, then auto-sweep funds to permanent wallets.

## Key Features

- ✅ Single-use ephemeral Stellar accounts
- ✅ No seed phrase management for recipients
- ✅ Automatic sweep to permanent wallets
- ✅ Time-based expiration with fund recovery
- ✅ Composable with existing payment platforms

## Built during the hackathon

The agent payments and passkey claim work was built during the hackathon. The MCP server lives in [`agent-mcp/`](./agent-mcp/README.md), with a six-step demo and recording plan in [`agent-mcp/DEMO.md`](./agent-mcp/DEMO.md). Contract IDs, example testnet transaction hashes, and the submission checklist are in [`docs/hackathon-submission.md`](./docs/hackathon-submission.md).

| PR | Merged | What shipped |
| --- | --- | --- |
| [#1363](https://github.com/bridgelet-org/bridgelet/pull/1363) | 2026-12-23 | Passkey smart-account claim flow (opt-in, testnet). |
| [#1364](https://github.com/bridgelet-org/bridgelet/pull/1364) | 2026-12-23 | Stdio MCP payment server: sign in, create and fund a payment, status/list/budget tools. |
| [#1365](https://github.com/bridgelet-org/bridgelet/pull/1365) | 2026-12-24 | Human-owned spending policy with per-payment caps, rolling daily budgets, recipient allowlists, and out-of-band approvals. |
| [#1366](https://github.com/bridgelet-org/bridgelet/pull/1366) | 2026-12-24 | Claim links stay server-side; server-side email delivery, rotation, and result/error redaction. |
| [#1367](https://github.com/bridgelet-org/bridgelet/pull/1367) | 2026-12-24 | Append-only audit log and `list_audit`, pause/resume kill switch, persistent rate limits, and prompt-injection tests. |

**Honest status:** this is a testnet, unaudited hackathon build, not production-ready custody or payment infrastructure.

- The agent signs with a hot Stellar key supplied through its environment (no HSM/KMS), and the underlying sweep authorization is in development mode.
- Bridgelet payouts remain **custodial**: the SDK/backend holds ephemeral account keys and executes the sweep/payout.
- Agent limits, approvals, rate limits, pause, and audit are enforced **in the MCP server process, not on-chain**. Anyone who controls the host, policy file, state directory, or server code can change or bypass them.
- The passkey smart-account claim flow is testnet-only and unaudited. Contract IDs and example transactions are recorded in the [submission checklist](./docs/hackathon-submission.md); re-check the `bridgelet-core` deployment record before relying on them.

## Architecture

* **[bridgelet-core](https://github.com/bridgelet-org/bridgelet-core)**: Soroban smart contracts for on-chain restrictions
* **[bridgelet-sdk](https://github.com/bridgelet-org/bridgelet-sdk)**: Backend SDK and API (NestJS + TypeScript)
* **bridgelet-ui**: Reference UI demonstrating SDK integration (Next.js 16+, TypeScript, Tailwind CSS)
  └─ Located in `frontend/` within this repository
* **bridgelet-mobile**: Native cross-platform mobile client (React Native, Expo, TypeScript)
  └─ Located in `mobile/` within this repository (Active/In-Progress roadmap component)

## Repository Structure

This is a monorepo containing the docs, frontend reference implementation, and mobile application:

```text
bridgelet/
├── frontend/         # Next.js Reference UI
│   ├── app/          # App router pages (/, /send, /claim/[token])
│   ├── components/   # Reusable UI components
│   ├── lib/          # Utilities and SDK wrappers
│   └── ...
├── mobile/           # React Native / Expo Mobile Application
│   ├── app/          # Expo router screens
│   ├── services/     # Logger & storage services
│   └── README.md     # Mobile app documentation
├── agent-mcp/        # Standalone stdio MCP server for AI-agent payments
└── docs/             # Technical specifications and guides
```

## 📚 Documentation

Comprehensive documentation is available in the [`/docs`](./docs) directory:

| Document                                                                                               | Description                                      |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| [📐 Architecture Overview](./docs/architecture.mdx)                                                    | System design and component interactions         |
| [🔒 Security Model](./docs/security-model.mdx)                                                         | Security considerations and threat model         |
| [🚀 Getting Started](https://github.com/bridgelet-org/bridgelet/raw/main/docs/getting-started.pdf)     | Quick start guide for developers                 |
| [🔧 Integration Guide](https://github.com/bridgelet-org/bridgelet/raw/main/docs/integration-guide.pdf) | Step-by-step integration instructions            |
| [💡 Use Cases & Examples](./docs/use-cases.md)                                                         | Real-world use cases with runnable code samples |
| [📋 MVP Specification](https://github.com/bridgelet-org/bridgelet/raw/main/docs/mvp-specification.pdf) | Minimum viable product requirements              |
| [🧪 Testing Guide](./TESTING.md)                                                                       | Testing strategy, Lighthouse CI, and guidelines  |
| [🔗 Compatibility Matrix](./docs/compatibility.md)                                                     | Which frontend releases are verified against which bridgelet-sdk / bridgelet-core versions |
| [🔐 Varial Sender Signing Experiment](./docs/experiments/varial-sender-signing.md)               | Client-side Varial signing for account creation |
| [Agent MCP Server](./agent-mcp/README.md)                                                           | Security model, tools, testnet setup, and client config for AI-agent payments |
| [Agent MCP Demo Script](./agent-mcp/DEMO.md)                                                        | Six-step demo prompts, recording plan, and pre-flight checklist |
| [Hackathon Submission Checklist](./docs/hackathon-submission.md)                                    | Contract IDs, example testnet transaction hashes, and status/checklist |

> **📌 Note:** If PDFs don't render in your browser, click the links above to download them directly, or see the [docs directory](./docs) for more information.

This documentation is actively maintained and will evolve as the project progresses.

## Quick Start

### Frontend Setup

The reference UI is built with **Next.js 16+**, **TypeScript 5+** (Strict Mode), and **Tailwind CSS**.

To run the frontend locally:

```bash
# Navigate to the frontend directory
cd frontend

# Set up environment variables
cp .env.example .env.local

# Install dependencies
npm install

# Run the development server
npm run dev
```

The application will be available at `http://localhost:3000`. 

#### Core Pages:
- `/`: Homepage & animated How It Works explainer
- `/send`: Sender Flow (Create ephemeral account)
- `/claim/[token]`: Recipient Flow (Direct claim redemption)

### SDK & Core Setup

For backend or smart contract development, please refer to the specific repositories:
- [bridgelet-sdk](https://github.com/bridgelet-org/bridgelet-sdk) setup instructions
- [bridgelet-core](https://github.com/bridgelet-org/bridgelet-core) setup instructions

## Repositories

- **[bridgelet-sdk](https://github.com/bridgelet-org/bridgelet-sdk)** - Backend SDK (NestJS + TypeScript)
- **[bridgelet-core](https://github.com/bridgelet-org/bridgelet-core)** - Smart contracts (Soroban + Rust)
- **bridgelet** - Reference UI implementation and documentation (This repository)

Each repo is versioned and released independently: see the
[Compatibility Matrix](./docs/compatibility.md) for which combinations of
frontend / `bridgelet-sdk` / `bridgelet-core` versions are known to work
together, and [`.github/workflows/compatibility.yml`](./.github/workflows/compatibility.yml)
for the CI job that verifies it.

## MVP Scope (v0.1)

- Create single-use Stellar accounts programmatically
- Accept one inbound payment per account
- Lock outbound transfers to one destination
- Auto-sweep on claim
- Expire unclaimed accounts after time window

See [MVP Specification](https://github.com/bridgelet-org/bridgelet/raw/main/docs/mvp-specification.pdf) for complete details.

## Status

**Testnet, unaudited hackathon build.** Not production-ready custody or payment infrastructure.

See our [Public Roadmap](./ROADMAP.md) for future plans and milestones.

## Security

Security is critical for financial infrastructure. If you discover a vulnerability, please review our [Security Policy](./SECURITY.md) for responsible disclosure guidelines.

**Security Contact:** aminubabafatima8@gmail.com

## Contributing

We welcome contributions! See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

Please also review our [Code of Conduct](./CODE_OF_CONDUCT.md) and [Support Guide](./SUPPORT.md) before engaging.

Areas of interest:

- Soroban smart contract development
- Financial infrastructure for emerging markets
- Developer experience and SDK design

## License

MIT License - see [LICENSE](./LICENSE)

## Contact

- **Issues:** [GitHub Issues](https://github.com/bridgelet-org/bridgelet/issues)
- **Discussions:** [GitHub Discussions](https://github.com/bridgelet-org/bridgelet/discussions)
- - Support Overview: [SUPPORT.md](./SUPPORT.md)
  <!-- - Stellar Discord: [#bridgelet](https://discord.gg/stellardev) -->

---

**Built for the Stellar ecosystem 🌟**
