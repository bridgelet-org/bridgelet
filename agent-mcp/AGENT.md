# Try the Bridgelet agent

Ask Claude to send a testnet payment to an email address, within spending limits you control. The frontend and backend are already hosted, so you only run the small MCP server.

**You need:** [Node.js](https://nodejs.org) 20.19+ (22.12+ recommended; matches the `@stellar/stellar-sdk` engine requirement), Git and the [Claude Desktop app](https://claude.ai/download).

## 1. Set up

Run in any terminal (PowerShell, Git Bash or macOS Terminal), using your own email:

```sh
git clone https://github.com/bridgelet-org/bridgelet
cd bridgelet/agent-mcp
npm ci
npm run build
node setup.mjs you@example.com
```

If you already cloned the repository, run `git pull` in it and continue from `cd bridgelet/agent-mcp`.

Replace `you@example.com` with **an email inbox you can open**. Claim emails go there (check spam), and the spending policy only allows payments to that address.

The last command creates and funds a testnet wallet, writes the spending policy to `~/bridgelet-agent-policy.json`, and writes a Claude Desktop config file to `~/bridgelet-agent-claude-config.json` with owner-only permissions. It prints only your public wallet address, the policy path and the config file path; the secret key stays in the generated config file and is never printed to the terminal.

Agent state (reservations, pending approvals, delivery records, rate limits and `audit.log`) is stored in `~/.bridgelet-agent` unless you set `AGENT_STATE_DIR`.

## 2. Connect Claude Desktop

The generated config file contains your secret key. Open it and copy its contents into Claude Desktop's config file:

- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`

You can open Claude Desktop's config file from the UI: click **☰** (top left) → **File** → **Settings** (or press **Ctrl + ,**; on macOS, **Cmd + ,**), select **Desktop app**, scroll to **Extensions**, click **Manage** under **Local MCP servers**, then click **Edit config**. Double-click `claude_desktop_config.json` to edit it.

1. If Claude Desktop's config file is empty, paste the entire contents of `~/bridgelet-agent-claude-config.json`.
2. If it already has settings, keep them and add only the `mcpServers` section from the generated file inside the outer `{ ... }`. Put a comma after the previous setting and before `"mcpServers"`:

   ```json
   {
     "existingSetting": true,
     "mcpServers": {
       "bridgelet-agent": {
         "...": "copy this object from the generated file"
       }
     }
   }
   ```

   If `mcpServers` already exists, add the `bridgelet-agent` entry inside it and separate entries with a comma. Save.
3. Quit Claude completely (**☰ → File → Exit**; on macOS also **Cmd + Q**) and reopen it. If you are testing from the Claude Code tab, quitting Claude completely also ends that Claude Code session.
4. Return to **Extensions** and check that `bridgelet-agent` shows **Running**.

The generated config uses the absolute path to the Node binary that ran `setup.mjs`. If you upgrade or remove Node, re-run `node setup.mjs you@example.com` and update your Claude Desktop config with the new generated file.

## 3. Try it

In a new chat, ask these in order. Every prompt must use the exact email you passed to `setup.mjs` (shown below as `you@example.com`); the spending policy refuses payments to any other address.

1. `Use bridgelet-agent to show my budget.`
2. `Send 1 XLM to you@example.com (use the same email I passed to setup.mjs).` The first `create_payment` can take about 20 seconds with no progress message while the hosted backend wakes up. Wait for the status to reach `pending_claim` before opening the link in the email. The email **may land in spam**, and the sender is a Gmail address for now. Open the email and claim it.
3. `Send 50 XLM to you@example.com (use the same email I passed to setup.mjs).` The policy refuses it because it is above the 5 XLM per-payment cap.
4. `Show the audit log.` A call is recorded after it returns, so the first `list_audit` can be empty; ask again if your latest call is not listed yet.

Payments at or above 4 XLM (4 to 5 XLM, inclusive) wait for human approval. Approve from `agent-mcp` with `node dist/cli.js approve <request-id>`, then ask Claude to retry. Approvals expire after 15 minutes.

Optional daily-limit demo: ask Claude to `Send 5 XLM to you@example.com (use the same email I passed to setup.mjs).` several times in a row (approve each request when prompted). Once about 20 XLM has been spent in 24 hours, the next payment is refused by the daily budget limit, even though each 5 XLM payment is within the per-payment cap. This shows the 20 XLM daily limit, whereas "Send 50 XLM" only shows the per-payment cap.

## Troubleshooting

| Problem                        | Fix                                                                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First request fails or is slow | The hosted backend may be waking up. The first `create_payment` can take about 20 seconds with no progress message. Wait a minute, then check the payment list before sending again.                              |
| Server shows **Failed**        | Check that the config is valid JSON, then fully restart Claude.                                                                                                                                                 |
| `delivery: "failed"`           | The payment exists, so don't send it again. Ask Claude to resend the claim email.                                                                                                                               |
| Status shows `pending_payment` | Funding confirmation can take a few minutes on the hosted backend. Wait until it shows `pending_claim` before opening the claim link; ask Claude to check the status again. Don't send the payment again.       |
| `list_audit` looks empty       | Audit entries are written after each call returns. Ask Claude to show the audit log again.                                                                                                                      |
| Node was upgraded or removed   | Re-run `node setup.mjs you@example.com` and replace your Claude Desktop config with the new generated file.                                                                                                     |

## Good to know

- **Testnet only.** To claim with your own wallet, use a Stellar **testnet** address.
- **Links expire after 24 hours** by default.
- **Daily limit:** the agent can spend up to 20 XLM in 24 hours.
- **Approvals:** payments at or above the `requireApprovalAbove` threshold need human approval. Approvals expire after 15 minutes.
- **Locations:** the policy file is `~/bridgelet-agent-policy.json`, the generated Claude config is `~/bridgelet-agent-claude-config.json`, and the state directory (including `audit.log`) is `~/.bridgelet-agent` unless `AGENT_STATE_DIR` is set.
- **Node path:** the generated config records the absolute Node path used by `setup.mjs`. If you upgrade or remove Node, re-run setup and update the config.
- **Running `setup.mjs` again** creates a new wallet and overwrites the policy file and generated config file. Replace the old config in Claude and restart it.
- **No wallet? Use a passkey.** Open the claim link and choose **“No wallet? Create one with a passkey”** to create a testnet wallet and receive the funds, with no seed phrase.

Testnet only and unaudited. Full details are in the [README](./README.md).
