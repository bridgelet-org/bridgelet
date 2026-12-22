import {
  test,
  expect,
  signInViaApi,
  WALLET_PK,
  OTHER_WALLET_PK,
  LEGACY_CLAIM_LINKS_KEY,
  STUB_SDK_URL,
  SHARED_SDK_TOKEN_SENTINEL,
} from './fixtures';

type StubRequest = {
  method: string;
  path: string;
  authorization: string | null;
};

test.describe('Authorization regression tests (#1285)', () => {
  test('a signed-out history visit makes no accounts request', async ({ page }) => {
    const accountRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/accounts')) accountRequests.push(request.url());
    });

    await page.goto('/send/history');

    await expect(page.getByRole('heading', { name: /sent payments/i })).toBeVisible();
    await expect(page.getByText('Payments you created')).toBeVisible();
    await expect(page.getByText(/sign in with your wallet/i)).toBeVisible();
    await page.waitForTimeout(500);
    expect(accountRequests).toHaveLength(0);
  });

  test('all accounts routes return 401 without the session cookie', async ({ page }) => {
    const id = 'stub-claim-1';

    expect((await page.request.get('/api/accounts')).status()).toBe(401);
    expect(
      (
        await page.request.post('/api/accounts', {
          data: { fundingSource: WALLET_PK, amount: '1', expiresIn: 86400 },
        })
      ).status(),
    ).toBe(401);
    expect((await page.request.get(`/api/accounts/${id}`)).status()).toBe(401);
    expect((await page.request.get(`/api/accounts/${id}/events`)).status()).toBe(401);
    expect(
      (
        await page.request.post('/api/accounts/prepare', {
          data: { fundingSource: WALLET_PK },
        })
      ).status(),
    ).toBe(401);
    expect((await page.request.post(`/api/accounts/${id}/claim-link`, { data: {} })).status()).toBe(
      401,
    );
  });

  test('stores the sender token only in an httpOnly cookie', async ({ page }) => {
    await signInViaApi(page, WALLET_PK);

    const cookies = await page.context().cookies();
    const sessionCookie = cookies.find((cookie) => cookie.name === 'bridgelet_session');
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.sameSite).toBe('Lax');
    expect(sessionCookie?.value).toBeTruthy();

    await page.goto('/send/history');
    await expect(page.getByText('10.0000000 XLM').first()).toBeVisible();

    const storage = await page.evaluate(() => ({
      local: Object.assign({}, window.localStorage),
      session: Object.assign({}, window.sessionStorage),
      cookie: document.cookie,
    }));

    const serialized = JSON.stringify(storage.local) + JSON.stringify(storage.session);
    expect(serialized).not.toContain(sessionCookie!.value);
    expect(storage.cookie).not.toContain('bridgelet_session');
  });

  test('refresh as sender A only shows A payments', async ({ page }) => {
    await signInViaApi(page, WALLET_PK);
    await page.goto('/send/history');

    await expect(page.getByText('10.0000000 XLM').first()).toBeVisible();
    await expect(page.getByText('77.0000000 XLM')).toHaveCount(0);

    await page.reload();

    await expect(page.getByText('10.0000000 XLM').first()).toBeVisible();
    await expect(page.getByText('77.0000000 XLM')).toHaveCount(0);
  });

  test('switching sender replaces the session and hides the previous sender', async ({ page }) => {
    await signInViaApi(page, WALLET_PK);
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/auth/session');
        return ((await response.json()) as { address?: string }).address;
      })
      .toBe(WALLET_PK);

    await signInViaApi(page, OTHER_WALLET_PK);

    await expect
      .poll(async () => {
        const response = await page.request.get('/api/auth/session');
        return ((await response.json()) as { address?: string }).address;
      })
      .toBe(OTHER_WALLET_PK);

    await page.goto('/send/history');
    await expect(page.getByText('77.0000000 XLM')).toBeVisible();
    await expect(page.getByText('10.0000000 XLM')).toHaveCount(0);
  });

  test('forwards the signed-in user token and never a shared token', async ({ page }) => {
    await signInViaApi(page, OTHER_WALLET_PK);
    const cookies = await page.context().cookies();
    const senderToken = cookies.find((cookie) => cookie.name === 'bridgelet_session')?.value;
    expect(senderToken).toBeTruthy();

    await page.goto('/send/history');
    await expect(page.getByText('77.0000000 XLM')).toBeVisible();

    const response = await page.request.get(`${STUB_SDK_URL}/__stub/requests`);
    expect(response.ok()).toBeTruthy();
    const body = (await response.json()) as { requests: StubRequest[] };

    expect(
      body.requests.some(
        (request) =>
          request.path === '/accounts' && request.authorization === `Bearer ${senderToken}`,
      ),
    ).toBe(true);
    expect(JSON.stringify(body.requests)).not.toContain(SHARED_SDK_TOKEN_SENTINEL);
  });

  test('gets a fresh link for pending payments only and does not persist it', async ({ page }) => {
    await signInViaApi(page, WALLET_PK);
    await page.goto('/send/history');

    const pendingItem = page
      .getByRole('listitem')
      .filter({ has: page.locator('[title="stub-claim-1"]') });
    const claimedItem = page
      .getByRole('listitem')
      .filter({ has: page.locator('[title="stub-claimed-1"]') });

    await expect(pendingItem.getByRole('button', { name: /get new link/i })).toBeVisible();
    await expect(claimedItem.getByRole('button', { name: /get new link/i })).toHaveCount(0);

    await pendingItem.getByRole('button', { name: /get new link/i }).click();

    await expect(pendingItem.getByText(/old link no longer works/i)).toBeVisible();
    const freshLink = pendingItem.getByTestId('recovered-claim-link-stub-claim-1');
    await expect(freshLink).toBeVisible();
    await expect(freshLink).toHaveAttribute('href', /\/claim\/rotated-stub-claim-1$/);

    const stored = await page.evaluate(() => ({
      local: Object.assign({}, window.localStorage),
      session: Object.assign({}, window.sessionStorage),
    }));
    expect(JSON.stringify(stored)).not.toContain('rotated-stub-claim-1');

    await page.goto('/send');
    await page.goto('/send/history');
    await expect(page.getByText(/rotated-stub-claim-1/i)).toHaveCount(0);

    await page.reload();
    await expect(page.getByText(/rotated-stub-claim-1/i)).toHaveCount(0);
  });

  test('handles 401 and 404 history responses without crashing', async ({ page }) => {
    await signInViaApi(page, WALLET_PK);
    const accountsListUrl = /\/api\/accounts(\?.*)?$/;

    await page.route(accountsListUrl, (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }),
      }),
    );
    await page.goto('/send/history');

    await expect(page.getByRole('alert').filter({ hasText: /session has expired/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /sign in again/i })).toBeVisible();
    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);

    await page.unroute(accountsListUrl);
    await page.route(accountsListUrl, (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }),
      }),
    );
    await page.reload();

    await expect(
      page.getByRole('alert').filter({ hasText: /couldn't find your payments/i }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: /sent payments/i })).toBeVisible();
    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
  });

  test('sign out clears the session cookie', async ({ page }) => {
    await signInViaApi(page, WALLET_PK);
    expect((await page.request.get('/api/accounts')).status()).toBe(200);

    expect((await page.request.post('/api/auth/sign-out')).ok()).toBeTruthy();

    const session = (await (await page.request.get('/api/auth/session')).json()) as {
      authenticated?: boolean;
    };
    expect(session.authenticated).toBe(false);
    expect((await page.request.get('/api/accounts')).status()).toBe(401);
  });

  test('seeded legacy claim links are not rendered and are purged', async ({ page }) => {
    const leakedUrl = 'https://app.example/claim/leaked-legacy-token';
    await page.addInitScript(
      ({ key, claimUrl }) => {
        window.localStorage.setItem(
          key,
          JSON.stringify({
            'stub-claim-1': { claimUrl, savedAt: new Date().toISOString() },
          }),
        );
      },
      { key: LEGACY_CLAIM_LINKS_KEY, claimUrl: leakedUrl },
    );

    await signInViaApi(page, WALLET_PK);
    await page.goto('/send/history');

    await expect(page.getByText('10.0000000 XLM')).toBeVisible();
    await expect(page.getByText(/leaked-legacy-token/i)).toHaveCount(0);
    await expect
      .poll(() => page.evaluate((key) => window.localStorage.getItem(key), LEGACY_CLAIM_LINKS_KEY))
      .toBeNull();
  });
});
