# Try the Bridgelet agent

Ask Claude to send a testnet payment to an email address, within spending limits you control. The frontend and backend are already hosted, so you only run the small MCP server.

**You need:** [Node.js](https://nodejs.org) 22.12+, Git and the [Claude Desktop app](https://claude.ai/download).

## 1. Set up

Run in any terminal (PowerShell, Git Bash or macOS Terminal), using your own email:

```sh
git clone https://github.com/bridgelet-org/bridgelet
cd bridgelet/agent-mcp
npm ci
npm run build
node setup.mjs you@example.com
```

The last command creates and funds a testnet wallet, writes a spending policy and prints your config.

## 2. Connect Claude Desktop

1. Open **Settings → Desktop app → Extensions → Edit config**.
2. Open `claude_desktop_config.json` and paste in the printed config. If the file already has content, add only the `mcpServers` entry.
3. Quit Claude completely (tray icon → **Quit**) and reopen it.

## 3. Try it

In a new chat, ask these in order:

1. `Use bridgelet-agent to show my budget.`
2. `Send 1 XLM to you@example.com.` Then open the email (**check your spam folder**) and claim it.
3. `Send 50 XLM to you@example.com.` The policy refuses it.
4. `Show the audit log.`

Payments from 4 to 5 XLM wait for human approval. Approve from `agent-mcp` with `node dist/cli.js approve <request-id>`, then ask Claude to retry.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| First request fails or is slow | The hosted backend may be waking up. Wait a minute, then check the payment list before sending again. |
| Server shows **Failed** | Check that the config is valid JSON, then fully restart Claude. |
| `delivery: "failed"` | The payment exists, so don't send it again. Ask Claude to resend the claim email. |
| Status shows `pending_payment` | Funding confirmation can take a few minutes on the hosted backend. Wait, then ask Claude to check the status again. Don't send the payment again. Claim once it shows `pending_claim`. |

Testnet only and unaudited. Full details are in the [README](./README.md).
