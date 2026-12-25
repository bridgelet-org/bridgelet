// Usage (from agent-mcp, after `npm run build`): node setup.mjs you@example.com
import { Keypair } from '@stellar/stellar-sdk';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const email = process.argv[2];
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail('Usage: node setup.mjs you@example.com');
}
const server = fileURLToPath(new URL('./dist/index.js', import.meta.url));
if (!existsSync(server)) fail('Build first: npm ci && npm run build');

const keypair = Keypair.random();
console.log('Funding a new testnet wallet...');
const response = await fetch(`https://friendbot.stellar.org?addr=${keypair.publicKey()}`);
if (!response.ok) fail(`Friendbot failed (HTTP ${response.status}). Run this again.`);

const policyFile = join(homedir(), 'bridgelet-agent-policy.json');
writeFileSync(policyFile, JSON.stringify({
  allowedAssets: ['XLM'],
  maxPerPayment: { XLM: '5' },
  dailyBudget: { XLM: '20' },
  maxExpiryHours: 24,
  allowedRecipients: [email],
  requireApprovalAbove: { XLM: '4' },
}, null, 2));

const config = {
  mcpServers: {
    'bridgelet-agent': {
      command: process.execPath,
      args: [server],
      env: {
        BRIDGELET_SDK_URL: 'https://bridgelet-sdk.onrender.com',
        APP_URL: 'https://bridgelet.vercel.app',
        BRIDGELET_NETWORK: 'testnet',
        AGENT_STELLAR_SECRET: keypair.secret(),
        AGENT_POLICY_FILE: policyFile,
      },
    },
  },
};
const configFile = join(homedir(), 'bridgelet-agent-claude-config.json');
writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, {
  encoding: 'utf8',
  mode: 0o600,
});
try {
  chmodSync(configFile, 0o600);
} catch {
  // Windows best-effort: the file is still written under the user's home.
}
console.log(`\nWallet: ${keypair.publicKey()}`);
console.log(`Policy: ${policyFile}`);
console.log(`Claude Desktop config: ${configFile}`);
console.log(`\nThe config file contains your secret key and was written with owner-only permissions.
Never share or commit it. Paste it into Claude Desktop:
1. Open Claude Desktop's config file:
   - Windows: %APPDATA%\\Claude\\claude_desktop_config.json
   - macOS: ~/Library/Application Support/Claude/claude_desktop_config.json
2. If that file is empty, paste the entire contents of ${configFile}.
   If it already has content, add only the "mcpServers" section from ${configFile} inside the outer braces, separated by a comma.
3. Quit Claude completely (File -> Exit) and reopen it.`);
