import { test, expect, signInViaApi, WALLET_PK, LEGACY_CLAIM_LINKS_KEY } from './fixtures';

test.describe('Authorization regression tests (#1285)', () => {
  test('a signed-out history visit makes no accounts request', async ({ page }) => {
    const accountRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/accounts')) accountRequests.push(request.url());
    });

    await page.goto('/send/history');

    await expect(page.getByRole('heading', { name: /sent payments/i })).toBeVisible();
    await expect(page.getByText(/sign in with your wallet/i)).toBeVisible();
    await page.waitForTimeout(500);
    expect(accountRequests).toHaveLength(0);
  });

  test('all accounts routes return 401 without the session cookie', async ({ page }) => {
    const id = 'stub-claim-1';

    expect((await page.request.get('/api/accounts')).status()).toBe(401);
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
