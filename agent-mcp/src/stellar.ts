import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  parseAmountToStroops,
  parseAsset,
  parseDecimalToStroops,
} from './amount.js';
import { BridgeletNetwork } from './config.js';
import { networkPassphraseFor } from './bridgelet-client.js';

type FetchLike = typeof fetch;

export const HORIZON_URLS: Record<BridgeletNetwork, string> = {
  testnet: 'https://horizon-testnet.stellar.org',
  mainnet: 'https://horizon.stellar.org',
};

export class StellarPaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StellarPaymentError';
  }
}

interface StellarBalance {
  asset_type?: unknown;
  asset_code?: unknown;
  asset_issuer?: unknown;
  balance?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeHorizonError(body: unknown): string {
  if (!isRecord(body)) return '';
  const extras = body['extras'];
  if (isRecord(extras)) {
    const resultCodes = extras['result_codes'];
    if (isRecord(resultCodes)) {
      const parts: string[] = [];
      const transaction = resultCodes['transaction'];
      if (typeof transaction === 'string') parts.push(transaction);
      const operations = resultCodes['operations'];
      if (Array.isArray(operations)) {
        for (const code of operations) {
          if (typeof code === 'string') parts.push(code);
        }
      }
      if (parts.length > 0) return parts.join(', ');
    }
  }
  const detail = body['detail'];
  if (typeof detail === 'string') {
    return detail.replace(/\s+/g, ' ').trim().slice(0, 180);
  }
  return '';
}

export interface StellarPaymentsOptions {
  network: BridgeletNetwork;
  keypair: Keypair;
  horizonUrl?: string;
  fetchImpl?: FetchLike;
}

export class StellarPayments {
  private readonly networkPassphrase: string;
  private readonly keypair: Keypair;
  private readonly sourceAddress: string;
  private readonly horizonUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: StellarPaymentsOptions) {
    this.networkPassphrase = networkPassphraseFor(options.network);
    this.keypair = options.keypair;
    this.sourceAddress = options.keypair.publicKey();
    this.horizonUrl = (
      options.horizonUrl ?? HORIZON_URLS[options.network]
    ).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async pay(params: {
    destination: string;
    asset: string;
    amount: string;
  }): Promise<{ txHash: string }> {
    try {
      Keypair.fromPublicKey(params.destination);
    } catch {
      throw new StellarPaymentError('Destination is not a valid Stellar address');
    }

    const parsedAsset = parseAsset(params.asset);
    const amountStroops = parseAmountToStroops(params.amount);
    const accountData = await this.loadSourceAccount();
    this.assertCanPay(
      accountData.balances,
      params.asset,
      parsedAsset,
      amountStroops,
    );

    const stellarAsset = parsedAsset.isNative
      ? Asset.native()
      : new Asset(parsedAsset.code, parsedAsset.issuer as string);

    let xdr: string;
    try {
      const transaction = new TransactionBuilder(
        new Account(this.sourceAddress, accountData.sequence),
        {
          fee: BASE_FEE,
          networkPassphrase: this.networkPassphrase,
        },
      )
        .addOperation(
          Operation.payment({
            destination: params.destination,
            asset: stellarAsset,
            amount: params.amount,
          }),
        )
        .setTimeout(60)
        .build();
      transaction.sign(this.keypair);
      xdr = transaction.toXDR();
    } catch {
      throw new StellarPaymentError('Unable to build the Stellar payment');
    }

    const response = await this.fetchImpl(`${this.horizonUrl}/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tx: xdr }).toString(),
    });
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // Ignore non-JSON Horizon responses and keep the message safe.
      }
      const detail = describeHorizonError(body);
      throw new StellarPaymentError(
        detail
          ? `Horizon rejected the payment: ${detail}`
          : `Horizon rejected the payment (HTTP ${response.status})`,
      );
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new StellarPaymentError('Horizon returned an invalid payment response');
    }
    if (!isRecord(body)) {
      throw new StellarPaymentError('Horizon returned an invalid payment response');
    }
    const txHash =
      typeof body['hash'] === 'string'
        ? body['hash']
        : typeof body['id'] === 'string'
          ? body['id']
          : '';
    if (txHash.length === 0) {
      throw new StellarPaymentError('Horizon did not return a payment hash');
    }
    return { txHash };
  }

  private async loadSourceAccount(): Promise<{
    sequence: string;
    balances: StellarBalance[];
  }> {
    const response = await this.fetchImpl(
      `${this.horizonUrl}/accounts/${encodeURIComponent(this.sourceAddress)}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
    );
    if (response.status === 404) {
      throw new StellarPaymentError('Agent wallet account was not found on Horizon');
    }
    if (!response.ok) {
      throw new StellarPaymentError(
        `Unable to load agent wallet from Horizon (HTTP ${response.status})`,
      );
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new StellarPaymentError('Horizon returned an invalid account response');
    }
    if (
      !isRecord(body) ||
      typeof body['sequence'] !== 'string' ||
      !Array.isArray(body['balances'])
    ) {
      throw new StellarPaymentError('Horizon returned an invalid account response');
    }

    return {
      sequence: body['sequence'],
      balances: body['balances'] as StellarBalance[],
    };
  }

  private assertCanPay(
    balances: StellarBalance[],
    requestedAsset: string,
    parsedAsset: ReturnType<typeof parseAsset>,
    amountStroops: bigint,
  ): void {
    const matching = balances.filter((balance) => {
      if (!isRecord(balance)) return false;
      if (parsedAsset.isNative) return balance['asset_type'] === 'native';
      return (
        balance['asset_type'] !== 'native' &&
        balance['asset_code'] === parsedAsset.code &&
        balance['asset_issuer'] === parsedAsset.issuer
      );
    });

    const balance = matching[0];
    if (!balance) {
      throw new StellarPaymentError(
        parsedAsset.isNative
          ? 'Agent wallet has no XLM balance on Horizon'
          : `Agent wallet does not trust issued asset ${requestedAsset}`,
      );
    }

    let availableStroops: bigint;
    try {
      availableStroops =
        typeof balance['balance'] === 'string'
          ? parseDecimalToStroops(balance['balance'])
          : -1n;
    } catch {
      availableStroops = -1n;
    }
    if (availableStroops < amountStroops) {
      throw new StellarPaymentError(
        `Agent wallet has insufficient ${parsedAsset.code} balance`,
      );
    }
  }
}
