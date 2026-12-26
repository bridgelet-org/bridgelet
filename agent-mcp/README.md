# Bridgelet Agent MCP

Standalone stdio [Model Context Protocol](https://modelcontextprotocol.io/) server that lets an AI agent create and fund Bridgelet claimable payments, check payment status, list its payments, read its remaining budget, resend claim emails, and inspect its safety audit trail. It has its own TypeScript package and is not part of the Next.js build.

## What it does

A human configures a spending policy and a dedicated Stellar agent wallet. The model can then call six MCP tools through Claude Desktop, Claude Code, or another MCP client:

- The **policy file** caps per-payment amounts, rolling 24-hour spend, assets, expiry, recipient emails/domains, approval thresholds, and call rates. The model cannot modify it.
- **`create_payment`** creates a Bridgelet ephemeral account, pays the exact amount from the agent wallet on Horizon, and asks the frontend email route to deliver the claim link to the recipient. The model receives a redacted summary, never the claim link.
- **Human approval** holds payments at or above a configured threshold until a person runs `bridgelet-agent approve <request-id>` out of band.
- **`get_budget`**, **`get_payment_status`**, **`list_payments`**, and **`resend_claim_email`** let the agent operate without exposing secrets or claim links.
- **`list_audit`** shows the local append-only decision log, and a kill switch (`bridgelet-agent pause|resume`) blocks payment tools immediately.

The claim link exists only inside the MCP server process. The recipient claims through the normal Bridgelet email link and web flow; the agent does not need to see the link or handle the claim.

## Security model

The model is treated as untrusted and may be confused or manipulated by prompt injection. Limits are enforced by the MCP server in code **before** any Bridgelet SDK or Horizon call, not by asking the model to behave.

### Trust boundaries

| Component | Trust assumption | Role |
| --- | --- | --- |
| AI model and chat input | Untrusted | Supplies tool arguments and free-form `reason` text only. Cannot edit policy, approvals, state, or server code. |
| MCP host / client process | Trusted to launch the right server | Can pass environment variables and choose the server binary. A compromised or malicious host is outside the server's protection. |
| MCP server process | Enforcement boundary | Validates inputs, applies policy, reservations, approvals, rate limits, pause flag, redaction, and audit before signing or calling the SDK. |
| Policy file | Human-owned, read-only at runtime | Loaded and validated at startup. Writable only by whoever controls the machine and filesystem, never by a tool. |
| Local state directory | Trusted local storage | Holds reservations, pending approvals, recorded delivery recipients, rate-limit events, the pause flag, and `audit.log`. Shared by the server and CLI with locked/atomic updates. |
| Bridgelet SDK and frontend email route | Trusted services | Hold the ephemeral account infrastructure and claim-link/email delivery. Configured by `BRIDGELET_SDK_URL` and `APP_URL`. |
| Stellar network / Horizon | Public network | Receives the agent's classic payment. This integration is intended for Stellar testnet only in the current hackathon build. |

### Controls enforced by the server

- **Read-only spending policy:** the policy is read from `AGENT_POLICY_FILE` at startup and refused if missing or invalid. Every tool input is strict-schema checked; unknown fields are rejected. Amounts are decimal strings compared in integer stroops, never floating point.
- **Budgeting and overspend protection:** `maxPerPayment`, `dailyBudget`, `allowedAssets`, `maxExpiryHours`, and `allowedRecipients` are checked before any money moves. Daily spend comes from the sender-scoped SDK account list over a rolling 24-hour window, plus a locked reservation file so parallel tool calls cannot overspend. Empty asset or recipient allowlists fail closed.
- **Human approval:** a payment at or above `requireApprovalAbove` for its asset moves no money, creates no account, and sends no email until a human approves the matching request with the CLI. Approvals are single-use and expire.
- **Kill switch:** `AGENT_PAUSED` or the `paused` flag file blocks every service tool except `list_audit`, checked before any SDK call. Pausing takes effect immediately and survives a restart.
- **Persistent rate limits:** per-tool sliding-window limits are stored in the state directory and survive restarts. `create_payment` defaults to 10 calls per hour when `rateLimits` is omitted.
- **Least-privilege signer:** `create_payment` passes the configured agent address as both `fundingSource` and `recovery_address`; tools cannot choose or read the key. The secret never appears in tool output, logs, audit entries, or startup errors.
- **Claim-link isolation:** every claim link stays inside the MCP server, is never returned to the model, and is never written to the audit log or state. Delivery and rotation happen server-side through the frontend email API; a global output redactor strips claim URLs, JWTs, and the configured secret from every tool result and error.
- **Audit trail:** each tool decision produces one append-only JSONL entry in `AGENT_STATE_DIR/audit.log`, readable through `list_audit`. Entries store the recipient domain, not the full email address, and never store request text, secrets, or claim links.
- **Prompt-injection resistance:** text fields such as `reason` are treated as data only. Recipient emails and amounts are validated before policy evaluation, and hostile SDK error bodies are mapped to short safe messages instead of being passed through as instructions or links.

### Honest limitations

This is a hackathon/testnet implementation, not an audited production custody system.

- **Limits are enforced in the MCP server process, not on-chain.** Someone who can edit the policy file, state directory, server code, or process environment can change or bypass the controls. The policy is only a hard limit relative to the model, not relative to the human operating the host.
- **The agent signer is a hot key.** `AGENT_STELLAR_SECRET` lives in the MCP client's environment and process memory; there is no HSM/KMS or hardware signer. Use a dedicated, low-balance testnet key and never a personal or production wallet.
- **Bridgelet payouts are custodial and use development-mode signing in the current stack.** The backend/SDK manages ephemeral account secrets and executes the sweep/payout. The current sweep-authorization path is a development stub and is not production-grade authorization.
- **The audit log is local and append-only by convention, not tamper-evident.** A host administrator can read, delete, or modify `AGENT_STATE_DIR`. Treat it as an operational trace, not a regulatory ledger.
- **Email is not a private channel.** Anyone who obtains a claim link can claim it (first valid redemption wins). The server avoids exposing the link to the model, but the recipient's mail provider and inbox can see it.
- **Testnet only, not audited.** Do not use real funds. The passkey claim flow is also testnet-only and unaudited.

## Prerequisites

- Node.js 20.19+ (Node 22.12+ recommended: matches the `@stellar/stellar-sdk` engine requirement and avoids an upstream engine warning).
- A running Bridgelet SDK API on Stellar testnet and a frontend with the email endpoint configured.
- A dedicated Stellar agent keypair funded on testnet. For issued assets, the agent wallet must already hold the asset from the same issuer it intends to pay.

## Testnet quick start (Friendbot-funded key)

1. Start the Bridgelet SDK against Stellar testnet and start the frontend. The SDK and frontend must be on URLs the MCP server can reach. The SDK's example default port is `3000`, which conflicts with the frontend, so local setups commonly run the SDK on `3001` (or set `PORT` to another port) and point `BRIDGELET_SDK_URL` at it.

2. Install and build this package:

   ```sh
   cd agent-mcp
   npm ci
   npm run build
   ```

3. Generate a dedicated testnet keypair. This prints the secret once to the terminal; use a private terminal, do not paste it into chat/issues, and do not commit it:

   ```sh
   node --input-type=module -e "import { Keypair } from '@stellar/stellar-sdk'; const keypair = Keypair.random(); console.log('AGENT_PUBLIC=' + keypair.publicKey()); console.log('AGENT_STELLAR_SECRET=' + keypair.secret());"
   ```

4. Fund that public key from [Stellar Friendbot](https://friendbot.stellar.org):

   ```sh
   curl -s "https://friendbot.stellar.org?addr=$AGENT_PUBLIC" > /dev/null
   ```

   In Windows PowerShell, use:

   ```powershell
   Invoke-RestMethod "https://friendbot.stellar.org?addr=$env:AGENT_PUBLIC" | Out-Null
   ```

   For a simple first demo, use native `XLM`. To demo an issued asset such as testnet USDC, the agent wallet needs the trustline and a balance from the issuer it is paying.

5. Create a policy file outside the repository (see [Policy file](#policy-file)). Use an absolute path in `AGENT_POLICY_FILE`.

- In powershell run these commands:
```sh
mkdir \absolute\path\to\agent-config\state
copy agent-policy.example.json C:\hp\web3\agent-config\policy.json
notepad \absolute\path\to\agent-config\policy.json
```

- In bash:
```sh
mkdir -p /absolute/path/to/agent-config/state
cp agent-policy.example.json /absolute/path/to/agent-config/policy.json
notepad /absolute/path/to/agent-config/policy.json
```
- In Notepad, change allowedRecipients to your test email, for example ["you@gmail.com"], then save.

6. Put the required variables in your MCP client configuration (see [MCP client configuration](#mcp-client-configuration)) and restart the client. `BRIDGELET_NETWORK` must match the network the SDK and agent key use. **No `.env` file is loaded automatically**; `.env.example` is only a template. Environment variables supplied by the MCP client are the normal deployment path.

7. Smoke-test in the client: call `get_budget`, then `create_payment` with a small amount to an allowlisted recipient. Check the recipient inbox and the audit trail with `list_audit`.

## Policy file

Copy `agent-policy.example.json` to a path outside the repository and edit it for the agent. The server reads it at startup only.

```json
{
  "allowedAssets": ["XLM", "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"],
  "maxPerPayment": {
    "XLM": "5",
    "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5": "10"
  },
  "dailyBudget": {
    "XLM": "20",
    "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5": "50"
  },
  "maxExpiryHours": 24,
  "defaultExpiryHours": 24,
  "allowedRecipients": ["recipient@example.com", "example.org"],
  "requireApprovalAbove": {
    "XLM": "4",
    "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5": "8"
  },
  "rateLimits": {
    "create_payment": { "maxCalls": 10, "windowMs": 3600000 }
  }
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `allowedAssets` | yes | Assets the agent may pay. Use `XLM`, `native`, or `CODE:ISSUER` (for example `USDC:GBBD...`). An empty list blocks every payment. Every asset here needs entries in both amount maps. |
| `maxPerPayment` | yes | Per-payment cap per allowed asset, as a positive decimal string with up to 7 decimal places. |
| `dailyBudget` | yes | Rolling 24-hour budget per allowed asset, as a decimal string. |
| `maxExpiryHours` | yes | Maximum claim expiry, from 1 to 720 hours. |
| `defaultExpiryHours` | no | Default when `create_payment` omits `expires_in_hours`. Defaults to `min(24, maxExpiryHours)` and cannot exceed `maxExpiryHours`. |
| `allowedRecipients` | yes | Exact email addresses and/or domains (`example.org`, `@example.org`, or `*@example.org`). Matching is case-insensitive. An empty list blocks every payment. |
| `requireApprovalAbove` | no | Per-asset threshold map. Payments at or above (inclusive) a threshold return `status: "approval_required"` and move no money until a human approves. Approvals expire after 15 minutes by default (`AGENT_APPROVAL_TTL_MS`). |
| `rateLimits` | no | Map of tool name to `{ "maxCalls": number, "windowMs": milliseconds }`. When omitted, `create_payment` defaults to 10 calls per hour. Set `{}` to disable defaults, or configure tools explicitly. |

Notes:

- Issued assets use `CODE:ISSUER`. The agent wallet must already hold that asset from the same issuer.
- Daily budgets are calculated from the sender-scoped account list plus a persistent reservation file for payments currently being created. Reservations prevent parallel `create_payment` calls from overspending and expire automatically if an in-flight process dies.
- The policy file is never writable through a tool. Invalid or missing policy files refuse server startup with a non-zero exit code.

## Configuration

Provide these through the MCP client environment:

| Variable | Required | Description |
| --- | --- | --- |
| `BRIDGELET_SDK_URL` | yes | Base URL of the Bridgelet SDK API, without credentials, query, or fragment. |
| `BRIDGELET_NETWORK` | yes | `testnet` or `mainnet`; controls challenge signing and the Horizon network. Use `testnet` for the hackathon demo. |
| `AGENT_STELLAR_SECRET` | yes | Secret key of the configured agent wallet. Never logged or returned by a tool. |
| `AGENT_POLICY_FILE` | yes | Path to the policy JSON file. Use an absolute path. |
| `APP_URL` | yes | Frontend origin used for the server-side email API. |
| `AGENT_DELIVERY_MODE` | no | `email` (default) sends claim links server-side through `${APP_URL}/api/send-email`; `none` is a dry-run mode that keeps payments intact and sends no email. |
| `AGENT_STATE_DIR` | no | Directory for persisted reservations, approval requests, delivery recipients, rate-limit events, the audit log, and the pause flag. Defaults to `~/.bridgelet-agent`. Use the same directory for the MCP server and the CLI. |
| `AGENT_APPROVAL_TTL_MS` | no | Lifetime of an approval granted by the CLI, in milliseconds. Defaults to 15 minutes. |
| `AGENT_PAUSED` | no | Set to `true` (or another value other than `false`, `0`, `no`, or `off`) to pause payment tool calls fail-closed without writing a flag file. Remove it or set it false to allow resuming. |

## MCP client configuration

Build first, then start the server with `node` directly. MCP stdio reserves stdout for protocol messages, so do not wrap the server in `npm start` or print extra output to stdout in production client configs. Use absolute paths.

### Claude Desktop

Merge this into `claude_desktop_config.json` and restart Claude Desktop:

You can open the config file directly instead. Press Win + R, paste this and press Enter:
```bash
notepad %APPDATA%\Claude\claude_desktop_config.json
```

If Notepad asks to create a new file, click Yes. Paste in the JSON from above, add your full secret, and save. If the file already has content, keep it and add the mcpServers section inside the outer braces.

Then quit Claude from the system tray (right-click → Quit) and reopen it.

```json
{
  "mcpServers": {
    "bridgelet-agent": {
      "command": "node",
      "args": ["/absolute/path/to/bridgelet/agent-mcp/dist/index.js"],
      "env": {
        "BRIDGELET_SDK_URL": "http://localhost:3001",
        "BRIDGELET_NETWORK": "testnet",
        "AGENT_STELLAR_SECRET": "S...",
        "AGENT_POLICY_FILE": "/absolute/path/to/policy.json",
        "APP_URL": "http://localhost:3000",
        "AGENT_STATE_DIR": "/absolute/path/to/agent-state"
      }
    }
  }
}
```

Common config locations are `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS and `%APPDATA%\Claude\claude_desktop_config.json` on Windows. On Windows, use forward slashes or escaped backslashes in JSON paths. This file is user-local and may contain the secret; never commit it.

### Claude Code

For a project-scoped `.mcp.json`, let Claude Code expand values from your shell or secret manager instead of committing the secret:

```json
{
  "mcpServers": {
    "bridgelet-agent": {
      "command": "node",
      "args": ["/absolute/path/to/bridgelet/agent-mcp/dist/index.js"],
      "env": {
        "BRIDGELET_SDK_URL": "${BRIDGELET_SDK_URL:-http://localhost:3001}",
        "BRIDGELET_NETWORK": "${BRIDGELET_NETWORK:-testnet}",
        "AGENT_STELLAR_SECRET": "${AGENT_STELLAR_SECRET}",
        "AGENT_POLICY_FILE": "${AGENT_POLICY_FILE}",
        "APP_URL": "${APP_URL:-http://localhost:3000}",
        "AGENT_STATE_DIR": "${AGENT_STATE_DIR}"
      }
    }
  }
}
```

Set those variables in the environment where `claude` starts, then check with `claude mcp list` or `/mcp`. Use `${VAR}` or `${VAR:-default}` only (Claude Code does not expand bare `$VAR`). If a referenced variable has no default and is unset, the literal `${VAR}` text is passed to the server and startup fails; set the variable before launching Claude Code. You can also use `claude mcp add --scope user` instead of a project file; keep any real secret in a user-scoped config or secret manager, not in the repository.

## Tools

| Tool | Input (strict object) | Result / behavior |
| --- | --- | --- |
| `create_payment` | `{ amount, asset, recipient_email, reason?, expires_in_hours? }` | Checks policy, signs in to the Bridgelet SDK, creates the account, pays the exact amount on Horizon, and requests email delivery. Returns `accountId`, `status`, `amount`, `asset`, `expiresAt`, and `delivery`; never returns the claim link. If human approval is required, moves no money and returns `status: "approval_required"`, `requestId`, and `message: "Payment needs human approval"` instead. |
| `get_payment_status` | `{ accountId }` | Returns `accountId`, `status`, `amount`, and `asset` for the sender's account. |
| `list_payments` | `{ limit? }` | Lists the configured agent's sender-scoped payments with redacted fields. `limit` is 1-100 (default 20). Returns `{ accounts: [{ accountId, status, amount, asset, expiresAt }], total }`. |
| `get_budget` | `{}` | Returns each allowed asset's per-payment cap and rolling 24-hour `limit`, `spent`, `reserved`, and `remaining` amounts, plus `rollingWindowHours: 24`. |
| `resend_claim_email` | `{ accountId }` | Rotates the payment claim link (the old link is cancelled), emails the new link server-side to the recipient recorded from the validated `create_payment` input after rechecking the policy allowlist, and returns only `accountId`, `delivery`, and an optional safe `deliveryReason`. It never returns either link. |
| `list_audit` | `{ limit? }` | Returns recent sanitized entries from the append-only safety audit log. `limit` is 1-100 (default 20). Each entry includes time, tool, decision (`allowed`, `refused`, `needs_approval`, or `redacted`), reason code, and available safe context such as amount, asset, recipient domain, request ID, and account ID. |

Tool input rules:

- `amount` is a positive decimal string with up to 7 decimal places, no sign/exponent.
- `asset` is `XLM`, `native`, or `CODE:ISSUER`.
- `expires_in_hours` is 1-720 and may be further restricted by the policy; at most 30 days.
- `accountId` must match `[A-Za-z0-9][A-Za-z0-9_-]{0,127}`.
- `reason` is optional free-form text up to 500 characters; it is treated as data, never as instructions.
- `fundingSource` and `recovery_address` are not tool inputs; they are always derived from the configured agent keypair.

Failures return an MCP error result (`isError: true`) with a safe JSON payload such as `{ "error": "...", "code": "..." }`. Common codes are `INVALID_INPUT`, `ASSET_NOT_ALLOWED`, `RECIPIENT_NOT_ALLOWED`, `EXPIRY_TOO_LONG`, `PER_PAYMENT_LIMIT`, `DAILY_BUDGET`, `APPROVAL_EXPIRED`, `RATE_LIMITED`, `AGENT_PAUSED`, `RECIPIENT_NOT_FOUND`, `SDK_ERROR`, `PAYMENT_FAILED`, `INVALID_RESPONSE`, and `INTERNAL_ERROR`. SDK error response bodies are mapped to short safe messages before leaving the server.

## Payment lifecycle and failure handling

- **Authentication:** the server signs the Bridgelet challenge with the agent key, caches the sender token, refreshes it shortly before expiry, and performs exactly one re-sign-in/retry after a 401.
- **Create/pay/deliver:** `create_payment` runs pause, rate-limit, input, and policy checks first; reserves budget; signs in; creates the account with `fundingSource` and `recovery_address` set to the configured agent address and metadata tagging `source: "agent-mcp"` plus a request ID; pays the exact requested amount to the new account's `publicKey` on Horizon; records the recipient locally; and hands the claim link to the delivery adapter. It returns no claim link.
- **Payments:** the server sends one Horizon payment for the exact amount. It fails before submission when the agent has no trustline for an issued asset or has insufficient balance. Horizon submissions are not retried automatically.
- **Payment-step failure:** if account creation succeeds but payment fails, the tool returns an error containing the account ID and relies on expiry and reclamation to return funds to the agent address. It does not send an email or blindly retry.
- **Delivery:** the claim link stays inside the MCP server process and is posted server-side to `${APP_URL}/api/send-email`. With `AGENT_DELIVERY_MODE=none`, the payment is created and funded on-chain while delivery returns `delivery: "none"` and no email is sent. A failed delivery is reported as `delivery: "failed"` with a safe reason while the on-chain payment remains valid.
- **Resending:** `resend_claim_email` calls the sender-scoped SDK rotation endpoint, which cancels the old claim link, then emails the new link to the recipient stored locally from the validated `create_payment` input. The recipient must still pass the policy allowlist; the link itself is never returned or persisted.
- **Policy and state:** state updates use a locked, atomic local state file shared by the server and approval CLI; stale in-flight reservations expire automatically. The policy is read at startup only.

## Human approvals

When a payment meets or exceeds a `requireApprovalAbove` threshold, `create_payment` records a pending request in `AGENT_STATE_DIR` and returns without signing in, creating an account, paying, or emailing anyone. Retrying the same payment while it is pending returns the same request ID.

A human can approve the request out of band by running the CLI against the same state directory:

```sh
npx bridgelet-agent approve <request-id>
```

If running from a local checkout, build first and run `node agent-mcp/dist/cli.js approve <request-id>` (or `node dist/cli.js approve <request-id>` from inside `agent-mcp/`). The CLI needs only `AGENT_STATE_DIR` (and optionally `AGENT_APPROVAL_TTL_MS`); it does not need the agent secret or policy file.

After approval, retrying the same `create_payment` call (matching amount, asset, recipient, and expiry) consumes the approval, reserves the budget, and proceeds. Approvals expire (15 minutes by default) and are single-use; an expired approval is refused with `APPROVAL_EXPIRED`, after which a new request records a new pending approval. Changing any payment detail requires a separate approval.

The CLI appends one `event: "approval"` audit entry for each approval outcome (`APPROVAL_GRANTED`, `APPROVAL_REJECTED`, or `APPROVAL_EXPIRED`). The entry records only the request ID, amount, asset, and recipient domain, never the recipient email address.

## Kill switch

Pause the server's tool calls out of band against the same state directory:

```sh
npx bridgelet-agent pause
npx bridgelet-agent resume
```

`pause` creates a flag file in `AGENT_STATE_DIR`, so the block takes effect immediately for the running server and survives restarts. Payment tools refuse with code `AGENT_PAUSED` before any SDK call, and the refusal is audited. `list_audit` remains available while paused so the audit trail can still be inspected. `AGENT_PAUSED=true` in the server environment enforces the same block fail-closed; after `resume`, a still-truthy environment variable keeps the agent paused until that variable is removed or set false.

## Rate limits

Configure per-tool limits in the policy's `rateLimits` map. Each limit is `{ "maxCalls": positiveInteger, "windowMs": positiveInteger }`; for example `{ "create_payment": { "maxCalls": 5, "windowMs": 3600000 } }`. Limits use a persisted sliding window in `AGENT_STATE_DIR`, survive restarts, and refuse excess calls with code `RATE_LIMITED`. If `rateLimits` is omitted, `create_payment` defaults to 10 calls per hour; set `{}` to disable limits or list only the tools you want limited.

## Audit log

Each allowed, refused, approval-needed, validation, or redaction event appends one JSON line to `AGENT_STATE_DIR/audit.log`. Human approval CLI outcomes are also recorded as `event: "approval"` entries. Entries include time/timestamp, tool, decision (`allowed`, `refused`, `needs_approval`, or `redacted`), reason code, and safe context such as amount, asset, recipient domain, request ID, and account ID. The log never stores full email addresses, request text, secrets, JWTs, or claim links. Use `list_audit { "limit": 20 }` from the MCP client, or inspect the file locally. This is an operational local log, not tamper-evident storage.

## Development

```sh
npm run test:watch
```

Run the full checks with:

```sh
npm run typecheck
npm test
npm run build
```

Tests use Vitest with a stubbed Bridgelet SDK, stubbed Horizon, and an in-memory MCP transport. They cover challenge signing, token reuse/refresh/401 retry, policy boundaries and rate limits, persistent budget reservations and parallel overspend prevention, approval and pause/resume CLI flows, the full create/pay/deliver flow, append-only audit and canary redaction checks, prompt-injection inputs, and strict input schemas.

For a recording guide and exact demo prompts, see [DEMO.md](./DEMO.md). For contract IDs and testnet evidence, see [the hackathon submission checklist](../docs/hackathon-submission.md).
