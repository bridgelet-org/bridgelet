# Bridgelet Agent MCP

Standalone stdio [Model Context Protocol](https://modelcontextprotocol.io/) server that lets an AI agent create and fund Bridgelet claimable payments, check payment status, list its payments, and read its remaining budget. It has its own TypeScript package and is not part of the Next.js build.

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
     "allowedRecipients": ["recipient@example.com", "example.org"]
   }
   ```

   - Issued assets use `CODE:ISSUER`, for example `USDC:GBBD...`.
   - `allowedRecipients` accepts exact email addresses and domains (`example.org`, `@example.org`, or `*@example.org`).
   - The optional `requireApprovalAbove` map sets per-asset approval thresholds. Because this server has no approval workflow, payments at or above a threshold are refused.
   - Daily budgets cover a rolling 24-hour window and are calculated from the sender-scoped account list, plus in-process reservations for payments currently being created.

3. Provide the required configuration through the environment. **No `.env` file is loaded automatically**; `.env.example` is only a template. Environment variables supplied by the MCP client are the normal deployment path.

   | Variable | Required | Description |
   | --- | --- | --- |
   | `BRIDGELET_SDK_URL` | yes | Base URL of the Bridgelet SDK API, without credentials, query, or fragment. |
   | `BRIDGELET_NETWORK` | yes | `testnet` or `mainnet`; controls challenge signing and the Horizon network. |
   | `AGENT_STELLAR_SECRET` | yes | Secret key of the configured agent wallet. Never logged or returned by a tool. |
   | `AGENT_POLICY_FILE` | yes | Path to the policy JSON file. Use an absolute path. |
   | `APP_URL` | yes | Frontend origin used for the server-side email API. |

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
           "APP_URL": "https://app.example.com"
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
           "APP_URL": "http://localhost:3000"
         }
       }
     }
   }
   ```

## Tools

| Tool | Description |
| --- | --- |
| `create_payment { amount, asset, recipient_email, reason?, expires_in_hours? }` | Checks policy, signs in to the Bridgelet SDK, creates the account, pays the exact amount on Horizon, and requests email delivery. Returns `accountId`, `status`, `amount`, `asset`, `expiresAt`, and `delivery`; never returns the claim link. |
| `get_payment_status { accountId }` | Returns `accountId`, `status`, `amount`, and `asset` for the sender's account. |
| `list_payments { limit? }` | Lists the configured agent's sender-scoped payments with redacted fields. `limit` is 1-100 (default 20). |
| `get_budget {}` | Returns each allowed asset's per-payment cap and rolling 24-hour `limit`, `spent`, `reserved`, and `remaining` amounts. |

`amount` is a positive decimal string with up to 7 decimal places. `expires_in_hours` is 1-720 and may be further restricted by the policy. `fundingSource` and `recovery_address` are not tool inputs; they are always derived from the configured agent keypair.

## Behavior and safety

- **Authentication:** the server signs the Bridgelet challenge with the agent key, caches the sender token, refreshes it shortly before expiry, and performs exactly one re-sign-in/retry after a 401.
- **Payments:** `create_payment` sends one Horizon payment for the exact requested amount to the new account's `publicKey`. It fails before submission when the agent has no trustline for an issued asset or insufficient balance. Horizon submissions are not retried automatically.
- **Payment-step failure:** if account creation succeeds but payment fails, the tool returns an error containing the account ID and relies on expiry and reclamation to return funds to the agent address. It does not send an email or blindly retry.
- **Delivery:** the claim link is posted server-side to `${APP_URL}/api/send-email`; a failed delivery is reported as `delivery: "failed"` with a safe reason while the on-chain payment remains valid.
- **Redaction:** the configured agent secret, JWTs, claim links, and sensitive keys are redacted from tool results, tool errors, and startup error messages. Startup failures are written to stderr and set a non-zero exit code.

## Development

```sh
npm run test:watch
```

Tests use Vitest with a stubbed Bridgelet SDK, stubbed Horizon, and an in-memory MCP transport. They cover challenge signing, token reuse/refresh/401 retry, policy enforcement and budget reservations, transaction construction for native and issued assets, the full create/pay/deliver flow, redaction with canary values, and strict input schemas.
