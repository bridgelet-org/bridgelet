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

Replace `you@example.com` with **an email inbox you can open**. Claim emails go there (check spam), and the spending policy only allows payments to that address.

The last command creates and funds a testnet wallet, writes the spending policy and prints your config.

## 2. Connect Claude Desktop

1. Click **☰** (top left) → **File** → **Settings** (or press **Ctrl + ,**; on macOS, **Cmd + ,**).
2. Select **Desktop app**, scroll down to **Extensions** and click **Manage**.
3. Under **Local MCP servers**, click **Edit config**. This opens the folder containing `claude_desktop_config.json`.
4. Double-click the file to open it (choose Notepad or any text editor if asked).
5. Paste in the config printed by `setup.mjs`. If the file already has content, keep it and add only the `mcpServers` section, separated by a comma. Save.
6. Quit Claude completely (**☰ → File → Exit**) and reopen it.
7. Return to **Extensions** and check that `bridgelet-agent` shows **Running**.

## 3. Try it

In a new chat, ask these in order:

1. `Use bridgelet-agent to show my budget.`
2. `Send 1 XLM to you@example.com.` Then open the email (**check your spam folder**) and claim it.
3. `Send 50 XLM to you@example.com.` The policy refuses it.
4. `Show the audit log.`

Payments from 4 to 5 XLM wait for human approval. Approve from `agent-mcp` with `node dist/cli.js approve <request-id>`, then ask Claude to retry.

## Troubleshooting

| Problem                        | Fix                                                                                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First request fails or is slow | The hosted backend may be waking up. Wait a minute, then check the payment list before sending again.                                                                                  |
| Server shows **Failed**        | Check that the config is valid JSON, then fully restart Claude.                                                                                                                        |
| `delivery: "failed"`           | The payment exists, so don't send it again. Ask Claude to resend the claim email.                                                                                                      |
| Status shows `pending_payment` | Funding confirmation can take a few minutes on the hosted backend. Wait, then ask Claude to check the status again. Don't send the payment again. Claim once it shows `pending_claim`. |

## Good to know

- **Testnet only.** To claim with your own wallet, use a Stellar **testnet** address.
- **Links expire after 24 hours** by default.
- **Daily limit:** the agent can spend up to 20 XLM in 24 hours.
- **Running `setup.mjs` again** creates a new wallet and overwrites the policy file. Replace the old config in Claude and restart it.
- **No wallet? Use a passkey.** Open the claim link and choose **“No wallet? Create one with a passkey”** to create a testnet wallet and receive the funds, with no seed phrase.

Testnet only and unaudited. Full details are in the [README](./README.md).
