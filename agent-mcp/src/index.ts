#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Keypair } from '@stellar/stellar-sdk';
import { AuditLog } from './audit.js';
import {
  BridgeletClient,
  networkPassphraseFor,
} from './bridgelet-client.js';
import { loadConfig, loadPolicyFile } from './config.js';
import { EmailDelivery, NoneDelivery } from './delivery.js';
import { PauseSwitch } from './pause.js';
import { Redactor } from './redact.js';
import { AgentService } from './service.js';
import { createAgentServer } from './server.js';
import { StellarPayments } from './stellar.js';

export async function run(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const rawSecret = env['AGENT_STELLAR_SECRET'];
  const secrets =
    rawSecret && rawSecret.trim().length > 0
      ? [rawSecret, rawSecret.trim()]
      : [];
  let redactor = new Redactor(secrets);

  try {
    const config = loadConfig(env);
    const policy = loadPolicyFile(config.policyFile);
    const audit = new AuditLog(config.stateDir);
    const pauseSwitch = new PauseSwitch(config.stateDir);
    redactor = new Redactor({
      secrets,
      onAudit: (event) => audit.recordRedaction(event),
    });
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
    const delivery =
      config.deliveryMode === 'none'
        ? new NoneDelivery()
        : new EmailDelivery({ appUrl: config.appUrl });
    const service = new AgentService({
      policy,
      walletAddress: keypair.publicKey(),
      client,
      payments,
      delivery,
      stateDir: config.stateDir,
      auditLog: audit,
      pauseSwitch,
    });
    const server = createAgentServer({ service, redactor, auditLog: audit });
    await server.connect(new StdioServerTransport());
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown startup error';
    console.error(
      redactor.redactText(message, { tool: 'startup', phase: 'error' }),
    );
    process.exitCode = 1;
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  void run();
}
