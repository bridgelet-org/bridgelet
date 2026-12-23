import {
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { StellarPaymentError, StellarPayments } from '../src/stellar.js';
import {
  jsonResponse,
  requestUrl,
} from './helpers.js';

const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

describe('StellarPayments', () => {
  it('pays native XLM to the destination with a signed Horizon transaction', async () => {
    const agent = Keypair.random();
    const destination = Keypair.random().publicKey();
    let submittedXdr = '';
    let submitCount = 0;

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith(`/accounts/${agent.publicKey()}`)) {
        return jsonResponse({
          sequence: '42',
          balances: [{ asset_type: 'native', balance: '100.0000000' }],
        });
      }
      if (url === 'https://horizon-testnet.stellar.org/transactions') {
        submitCount += 1;
        submittedXdr = new URLSearchParams(String(init?.body)).get('tx') ?? '';
        return jsonResponse({ hash: 'b'.repeat(64) });
      }
      throw new Error(`Unexpected request ${url}`);
    };

    const payments = new StellarPayments({
      network: 'testnet',
      keypair: agent,
      fetchImpl,
    });
    const result = await payments.pay({
      destination,
      asset: 'XLM',
      amount: '2.5000000',
    });
    expect(result).toEqual({ txHash: 'b'.repeat(64) });
    expect(submitCount).toBe(1);

    const tx = TransactionBuilder.fromXdr(submittedXdr, Networks.TESTNET) as Transaction;
    expect(tx.source).toBe(agent.publicKey());
    expect(tx.sequence).toBe('43');
    expect(tx.operations).toHaveLength(1);
    const operation = tx.operations[0] as unknown as {
      type: string;
      destination: string;
      amount: string;
      asset: { isNative(): boolean };
    };
    expect(operation.type).toBe('payment');
    expect(operation.destination).toBe(destination);
    expect(operation.amount).toBe('2.5000000');
    expect(operation.asset.isNative()).toBe(true);
    expect(tx.signatures).toHaveLength(1);
    expect(
      agent.verify(tx.hash(), tx.signatures[0]!.signature),
    ).toBe(true);
  });

  it('pays an allowlisted issued asset the agent wallet trusts', async () => {
    const agent = Keypair.random();
    const destination = Keypair.random().publicKey();
    let submittedXdr = '';

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith(`/accounts/${agent.publicKey()}`)) {
        return jsonResponse({
          sequence: '7',
          balances: [
            {
              asset_type: 'credit_alphanum4',
              asset_code: 'USDC',
              asset_issuer: ISSUER,
              balance: '50.0000000',
            },
          ],
        });
      }
      if (url === 'https://horizon-testnet.stellar.org/transactions') {
        submittedXdr = new URLSearchParams(String(init?.body)).get('tx') ?? '';
        return jsonResponse({ hash: 'c'.repeat(64) });
      }
      throw new Error(`Unexpected request ${url}`);
    };

    const payments = new StellarPayments({
      network: 'testnet',
      keypair: agent,
      fetchImpl,
    });
    await payments.pay({
      destination,
      asset: `USDC:${ISSUER}`,
      amount: '3.25',
    });

    const tx = TransactionBuilder.fromXdr(submittedXdr, Networks.TESTNET) as Transaction;
    const operation = tx.operations[0] as unknown as {
      asset: { code: string; issuer: string; isNative(): boolean };
      amount: string;
    };
    expect(operation.asset.isNative()).toBe(false);
    expect(operation.asset.code).toBe('USDC');
    expect(operation.asset.issuer).toBe(ISSUER);
    expect(operation.amount).toBe('3.2500000');
  });

  it('refuses an issued asset the agent wallet does not trust without submitting', async () => {
    const agent = Keypair.random();
    let submitCount = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = requestUrl(input);
      if (url.includes('/accounts/')) {
        return jsonResponse({
          sequence: '1',
          balances: [{ asset_type: 'native', balance: '100.0000000' }],
        });
      }
      submitCount += 1;
      return jsonResponse({ hash: 'unexpected' });
    };
    const payments = new StellarPayments({
      network: 'testnet',
      keypair: agent,
      fetchImpl,
    });

    await expect(
      payments.pay({
        destination: Keypair.random().publicKey(),
        asset: `USDC:${ISSUER}`,
        amount: '1',
      }),
    ).rejects.toThrow(/does not trust issued asset/);
    expect(submitCount).toBe(0);
  });

  it('reports a Horizon rejection plainly and does not retry blindly', async () => {
    const agent = Keypair.random();
    let submitCount = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = requestUrl(input);
      if (url.includes('/accounts/')) {
        return jsonResponse({
          sequence: '1',
          balances: [{ asset_type: 'native', balance: '100.0000000' }],
        });
      }
      submitCount += 1;
      return jsonResponse(
        {
          title: 'Transaction Failed',
          extras: {
            result_codes: {
              transaction: 'tx_failed',
              operations: ['op_underfunded'],
            },
          },
        },
        400,
      );
    };
    const payments = new StellarPayments({
      network: 'testnet',
      keypair: agent,
      fetchImpl,
    });

    let caught: unknown;
    try {
      await payments.pay({
        destination: Keypair.random().publicKey(),
        asset: 'native',
        amount: '1',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StellarPaymentError);
    expect(String(caught)).toMatch(/op_underfunded/);
    expect(submitCount).toBe(1);
  });
});
