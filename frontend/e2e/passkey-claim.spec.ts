import { TransactionBuilder, Networks, xdr, type Transaction } from '@stellar/stellar-sdk';
import rpcFixture from './passkey-rpc-fixture.json';
import { test, expect } from './fixtures';

async function enableVirtualAuthenticator(page: import('@playwright/test').Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function mockSorobanRpc(page: import('@playwright/test').Page): Promise<void> {
  await page.route('https://soroban-testnet.stellar.org/**', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as {
      id: number;
      method: string;
      params?: { transaction?: string };
    };

    if (request.method === 'getLedgerEntries') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: rpcFixture.ledger,
        }),
      });
      return;
    }

    if (request.method === 'simulateTransaction') {
      const transaction = TransactionBuilder.fromXdr(
        request.params?.transaction ?? '',
        Networks.TESTNET,
      ) as Transaction;
      const operation = transaction.operations[0];
      if (
        !operation ||
        operation.type !== 'invokeHostFunction' ||
        operation.func.type !== 'hostFunctionTypeCreateContractV2'
      ) {
        throw new Error('Expected a CreateContractV2 deployment simulation');
      }

      const authEntry = new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function:
            xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
              operation.func.createContractV2,
            ),
          subInvocations: [],
        }),
      });

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            transactionData: rpcFixture.simulation.transactionData,
            minResourceFee: rpcFixture.simulation.minResourceFee,
            latestLedger: rpcFixture.simulation.latestLedger,
            results: [
              {
                auth: [authEntry.toXDR('base64')],
                xdr: rpcFixture.simulation.retvalXdr,
              },
            ],
          },
        }),
      });
      return;
    }

    throw new Error(`Unexpected Soroban RPC method: ${request.method}`);
  });
}

test.describe('Passkey smart-account claim', () => {
  test('creates a passkey account, relays deployment, and claims to the C address', async ({
    claimPage,
    page,
  }) => {
    await enableVirtualAuthenticator(page);
    await mockSorobanRpc(page);

    const relayRequests: Record<string, unknown>[] = [];
    const redeemRequests: Record<string, unknown>[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (url.endsWith('/claims/smart-account/relay')) {
        relayRequests.push(JSON.parse(request.postData() ?? '{}'));
      }
      if (url.endsWith('/claims/redeem')) {
        redeemRequests.push(JSON.parse(request.postData() ?? '{}'));
      }
    });

    await claimPage.goto('valid-claim-token');
    await claimPage.waitForClaimCard();

    await page.getByRole('button', { name: /create one with a passkey/i }).click();

    await expect(page.getByText('Your smart account address')).toBeVisible({ timeout: 30_000 });
    const smartAccountAddress = await page
      .locator('code')
      .filter({ hasText: /^C[A-Z2-7]{55}$/ })
      .first()
      .innerText();
    expect(smartAccountAddress).toMatch(/^C[A-Z2-7]{55}$/);

    await expect.poll(() => relayRequests.length).toBe(1);
    const relayRequest = relayRequests[0];
    expect(relayRequest).toMatchObject({ claimToken: 'valid-claim-token' });
    expect(typeof relayRequest?.['func']).toBe('string');
    expect(relayRequest?.['auth']).toEqual([expect.any(String)]);

    const funcXdr = relayRequest?.['func'] as string;
    const deploymentFunc = xdr.HostFunction.fromXDR(funcXdr, 'base64');
    expect(deploymentFunc.type).toBe('hostFunctionTypeCreateContractV2');
    if (!('createContractV2' in deploymentFunc)) {
      throw new Error('Expected CreateContractV2 deployment function');
    }
    const executable = deploymentFunc.createContractV2.executable;
    expect(executable.type).toBe('contractExecutableWasm');
    if (!('wasmHash' in executable)) {
      throw new Error('Expected WASM deployment executable');
    }
    expect(Buffer.from(executable.wasmHash.toBytes()).toString('hex')).toBe(
      'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
    );

    const authEntry = xdr.SorobanAuthorizationEntry.fromXDR(
      (relayRequest?.['auth'] as string[])[0] ?? '',
      'base64',
    );
    const rootFunction = authEntry.rootInvocation.function;
    expect(rootFunction.type).toBe('sorobanAuthorizedFunctionTypeCreateContractV2HostFn');
    if (!('createContractV2HostFn' in rootFunction)) {
      throw new Error('Expected CreateContractV2 root invocation');
    }
    expect(rootFunction.createContractV2HostFn.toXDR('base64')).toBe(
      deploymentFunc.createContractV2.toXDR('base64'),
    );

    await page.getByRole('button', { name: /claim now/i }).click();

    await expect(
      page.getByRole('heading', { name: 'Payment claimed!' }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('About your smart account')).toBeVisible();
    await expect(page.getByText('Smart account address')).toBeVisible();
    await expect(page.getByText(smartAccountAddress).last()).toBeVisible();
    await expect(page.getByRole('link', { name: /view smart account on stellar explorer/i })).toBeVisible();

    expect(redeemRequests).toEqual([
      {
        claimToken: 'valid-claim-token',
        destinationAddress: smartAccountAddress,
      },
    ]);
  });
});
