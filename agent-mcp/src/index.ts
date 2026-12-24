#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Keypair } from '@stellar/stellar-sdk';
import {
  BridgeletClient,
  networkPassphraseFor,
} from './bridgelet-client.js';
import { loadConfig, loadPolicyFile } from './config.js';
import { EmailDelivery } from './delivery.js';
import { Redactor } from './redact.js';
import { AgentService } from './service.js';
import { createAgentServer } from './server.js';
import { StellarPayments } from './stellar.js';

export async function run(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const redactor = new Redactor(
    env['AGENT_STELLAR_SECRET'] ? [env['AGENT_STELLAR_SECRET']] : [],
  );

  try {
    const config = loadConfig(env);
    const policy = loadPolicyFile(config.policyFile);
    const keypair = Keypair.fromSecret(config.stellarSecret);
    const client = new BridgeletClient({
      baseUrl: config.sdkUrl,
      networkPassphrase: networkPassphraseFor(config.network),
      keypair,
    });
    const payments = new StellarPayments({
      network: config.network,
      keypair,
    });
    const delivery = new EmailDelivery({ appUrl: config.appUrl });
    const service = new AgentService({
      policy,
      walletAddress: keypair.publicKey(),
      client,
      payments,
      delivery,
      stateDir: config.stateDir,
    });
    const server = createAgentServer({ service, redactor });
    await server.connect(new StdioServerTransport());
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown startup error';
    console.error(redactor.redactText(message));
    process.exitCode = 1;
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  void run();
}
