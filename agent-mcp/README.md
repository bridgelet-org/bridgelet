# Bridgelet Agent MCP

Standalone stdio [Model Context Protocol](https://modelcontextprotocol.io/) server that lets an AI agent create and fund Bridgelet claimable payments, check payment status, list its payments, read its remaining budget, and inspect its safety audit trail. It has its own TypeScript package and is not part of the Next.js build.

## Prerequisites

- Node.js 20.19+ (Node 22.12+ matches the `@stellar/stellar-sdk` engine requirement and avoids an upstream engine warning).
- A running Bridgelet SDK API and frontend with the email endpoint configured.
- A dedicated Stellar agent keypair funded on the selected network. For issued assets, the agent wallet must already hold the asset from the same issuer it intends to pay.

## How to run

1. Install dependencies, typecheck, build, and run the tests:

   ```sh
   cd agent-mcp
   npm ci
   npm run typecheck
   npm run build
   npm test
   ```

2. Create a policy file from `agent-policy.example.json` and keep it outside the repo. Edit the assets, limits, expiry, and recipient allowlist for your agent:

   ```json
   {
     "allowedAssets": ["XLM"],
     "maxPerPayment": { "XLM": "5" },
     "dailyBudget": { "XLM": "10" },
     "maxExpiryHours": 24,
     "defaultExpiryHours": 24,
     "allowedRecipients": ["recipient@example.com", "example.org"],
     "requireApprovalAbove": { "XLM": "4" },
     "rateLimits": {
       "create_payment": { "maxCalls": 10, "windowMs": 3600000 }
     }
   }
   ```

   - Issued assets use `CODE:ISSUER`, for example `USDC:GBBD...`.
   - `allowedRecipients` accepts exact email addresses and domains (`example.org`, `@example.org`, or `*@example.org`). An empty allowlist blocks every payment.
   - The optional `requireApprovalAbove` map sets per-asset approval thresholds. Payments at or above a threshold are recorded as pending and move no money until a human approves the request out of band.
   - Daily budgets cover a rolling 24-hour window and are calculated from the sender-scoped account list, plus a persistent reservation file for payments currently being created. Reservations prevent parallel `create_payment` calls from overspending and expire automatically if an in-flight process dies.
   - Optional `rateLimits` maps tool names to `{ maxCalls, windowMs }` limits enforced across restarts. When omitted, `create_payment` defaults to 10 calls per hour. To disable defaults or configure other tools, set `rateLimits` explicitly (`{}` disables all limits).

3. Provide the required configuration through the environment. **No `.env` file is loaded automatically**; `.env.example` is only a template. Environment variables supplied by the MCP client are the normal deployment path.

   | Variable | Required | Description |
   | --- | --- | --- |
   | `BRIDGELET_SDK_URL` | yes | Base URL of the Bridgelet SDK API, without credentials, query, or fragment. |
   | `BRIDGELET_NETWORK` | yes | `testnet` or `mainnet`; controls challenge signing and the Horizon network. |
   | `AGENT_STELLAR_SECRET` | yes | Secret key of the configured agent wallet. Never logged or returned by a tool. |
   | `AGENT_POLICY_FILE` | yes | Path to the policy JSON file. Use an absolute path. |
   | `APP_URL` | yes | Frontend origin used for the server-side email API. |
   | `AGENT_DELIVERY_MODE` | no | `email` (default) sends claim links server-side through `${APP_URL}/api/send-email`; `none` is a dry-run mode that keeps payments intact and sends no email. |
   | `AGENT_STATE_DIR` | no | Directory for persisted reservations, approval requests, delivery recipients, rate-limit events, the audit log, and the pause flag. Defaults to `~/.bridgelet-agent`. Use the same directory for the MCP server and the CLI. |
   | `AGENT_APPROVAL_TTL_MS` | no | Lifetime of an approval granted by the CLI, in milliseconds. Defaults to 15 minutes. |
   | `AGENT_PAUSED` | no | Set to `true` (or another value other than `false`, `0`, `no`, or `off`) to pause payment tool calls fail-closed without writing a flag file. Remove it or set it false to allow resuming. |

4. Build, then start the server with `node` directly. MCP stdio reserves stdout for protocol messages, so do not wrap the server in `npm start` in production client configs. Use absolute paths in the MCP client config:

   ```json
   {
     "mcpServers": {
       "bridgelet-agent": {
         "command": "node",
         "args": ["/absolute/path/to/bridgelet/agent-mcp/dist/index.js"],
         "env": {
           "BRIDGELET_SDK_URL": "https://sdk.example.com",
           "BRIDGELET_NETWORK": "testnet",
           "AGENT_STELLAR_SECRET": "S...",
           "AGENT_POLICY_FILE": "/absolute/path/to/policy.json",
           "APP_URL": "https://app.example.com",
           "AGENT_STATE_DIR": "/absolute/path/to/agent-state"
         }
       }
     }
   }
   ```

   Example for a local testnet setup:

   ```json
   {
     "mcpServers": {
       "bridgelet-agent": {
         "command": "node",
         "args": ["/absolute/path/to/bridgelet/agent-mcp/dist/index.js"],
         "env": {
           "BRIDGELET_SDK_URL": "http://localhost:4000",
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

## Tools

| Tool | Description |
| --- | --- |
| `create_payment { amount, asset, recipient_email, reason?, expires_in_hours? }` | Checks policy, signs in to the Bridgelet SDK, creates the account, pays the exact amount on Horizon, and requests email delivery. Returns `accountId`, `status`, `amount`, `asset`, `expiresAt`, and `delivery`; never returns the claim link. If human approval is required, moves no money and returns `status: "approval_required"`, `requestId`, and `message: "Payment needs human approval"` instead. |
| `get_payment_status { accountId }` | Returns `accountId`, `status`, `amount`, and `asset` for the sender's account. |
| `list_payments { limit? }` | Lists the configured agent's sender-scoped payments with redacted fields. `limit` is 1-100 (default 20). |
| `get_budget {}` | Returns each allowed asset's per-payment cap and rolling 24-hour `limit`, `spent`, `reserved`, and `remaining` amounts. |
| `resend_claim_email { accountId }` | Rotates the payment claim link (the old link is cancelled), emails the new link server-side to the recipient recorded from the validated `create_payment` input after rechecking the policy allowlist, and returns only `accountId`, `delivery`, and an optional safe `deliveryReason`. It never returns either link. |
| `list_audit { limit? }` | Returns recent sanitized entries from the append-only safety audit log. `limit` is 1-100 (default 20). Each entry includes time, tool, decision (`allowed`, `refused`, `needs_approval`, or `redacted`), reason code, and available safe context such as amount, asset, recipient domain, request ID, and account ID. |

`amount` is a positive decimal string with up to 7 decimal places. `expires_in_hours` is 1-720 and may be further restricted by the policy. `fundingSource` and `recovery_address` are not tool inputs; they are always derived from the configured agent keypair.

## Human approvals

When a payment meets or exceeds a `requireApprovalAbove` threshold, `create_payment` records a pending request in `AGENT_STATE_DIR` and returns without signing in, creating an account, paying, or emailing anyone. Retrying the same payment while it is pending returns the same request ID.

A human can approve the request out of band by running the CLI against the same state directory:

```sh
npx bridgelet-agent approve <request-id>
```

If running from a local checkout, build first and run `node agent-mcp/dist/cli.js approve <request-id>` or use `npx` from a package installation. The CLI needs only `AGENT_STATE_DIR` (and optionally `AGENT_APPROVAL_TTL_MS`); it does not need the agent secret or policy file.

After approval, retrying the same `create_payment` call (matching amount, asset, recipient, and expiry) consumes the approval, reserves the budget, and proceeds. Approvals expire (15 minutes by default) and are single-use; an expired approval is refused with `APPROVAL_EXPIRED`, after which a new request records a new pending approval. Changing any payment detail requires a separate approval.

## Kill switch

Pause the server's tool calls out of band against the same state directory:

```sh
npx bridgelet-agent pause
npx bridgelet-agent resume
```

`pause` creates a flag file in `AGENT_STATE_DIR`, so the block takes effect immediately for the running server and survives restarts. Payment tools refuse with code `AGENT_PAUSED` before any SDK call, and the refusal is audited. `list_audit` remains available while paused so the audit trail can still be inspected. `AGENT_PAUSED=true` in the server environment enforces the same block fail-closed; after `resume`, a still-truthy environment variable keeps the agent paused until that variable is removed or set false.

## Behavior and safety

- **Authentication:** the server signs the Bridgelet challenge with the agent key, caches the sender token, refreshes it shortly before expiry, and performs exactly one re-sign-in/retry after a 401.
- **Payments:** `create_payment` sends one Horizon payment for the exact requested amount to the new account's `publicKey`. It fails before submission when the agent has no trustline for an issued asset or insufficient balance. Horizon submissions are not retried automatically.
- **Policy and state:** the policy file is read at startup and is never writable through a tool. State updates use a locked, atomic local state file shared by the server and approval CLI; stale in-flight reservations expire automatically. Invalid or missing policy files refuse server startup with a non-zero exit code.
- **Payment-step failure:** if account creation succeeds but payment fails, the tool returns an error containing the account ID and relies on expiry and reclamation to return funds to the agent address. It does not send an email or blindly retry.
- **Delivery:** the claim link stays inside the MCP server process and is posted server-side to `${APP_URL}/api/send-email`. With `AGENT_DELIVERY_MODE=none`, the payment is created and funded on-chain while delivery returns `delivery: "none"` and no email is sent. A failed delivery is reported as `delivery: "failed"` with a safe reason while the on-chain payment remains valid.
- **Resending:** `resend_claim_email` calls the sender-scoped SDK rotation endpoint, which cancels the old claim link, then emails the new link to the recipient stored locally from the validated `create_payment` input. The recipient must still pass the policy allowlist; the link itself is never returned or persisted.
- **Redaction and audit:** the configured agent secret, JWTs, claim links, and sensitive keys are redacted from every tool result, tool error, audit entry, and startup error message. Each filter hit writes a safe JSON-line entry with decision `redacted` to `AGENT_STATE_DIR/audit.log` without the sensitive value. Every tool decision also appends exactly one sanitized line with its decision and reason code; the log stores only the recipient domain, never a full email address, and never stores request text, secrets, or claim links. The log is append-only at `AGENT_STATE_DIR/audit.log` and readable through `list_audit`. SDK error response bodies are mapped to short safe messages before leaving the server; startup failures are written to stderr and set a non-zero exit code.
- **Kill switch and rate limits:** the pause flag or `AGENT_PAUSED` is checked before tool calls so a paused agent refuses payments before any SDK request. Per-tool sliding-window rate limits are persisted in the state file, survive restarts, and refuse excess calls with code `RATE_LIMITED`.
- **Prompt injection resistance:** free-form text such as `reason` is treated only as data and never changes policy limits, approval rules, or allowlists. Recipient emails are validated before policy evaluation, and hostile SDK error text is discarded in favor of short status messages, so untrusted strings cannot trigger additional payments or claim-link disclosure.

## Development

```sh
npm run test:watch
```

Tests use Vitest with a stubbed Bridgelet SDK, stubbed Horizon, and an in-memory MCP transport. They cover challenge signing, token reuse/refresh/401 retry, policy boundaries and rate limits, persistent budget reservations and parallel overspend prevention, approval and pause/resume CLI flows, the full create/pay/deliver flow, append-only audit and canary redaction checks, prompt-injection inputs, and strict input schemas.
