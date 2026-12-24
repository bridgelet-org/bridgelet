// Usage (from agent-mcp, after `npm run build`): node setup.mjs you@example.com
import { Keypair } from '@stellar/stellar-sdk';
import { existsSync, writeFileSync } from 'node:fs';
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
console.log(`\nWallet: ${keypair.publicKey()}\nPolicy: ${policyFile}`);
console.log('\nPaste this into your Claude Desktop config (it contains a secret; never commit it):\n');
console.log(JSON.stringify(config, null, 2));
