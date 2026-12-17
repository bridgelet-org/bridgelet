import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { useEffect, useState } from 'react';
import { analytics, ERROR_TYPES, type ErrorType } from '../lib/analytics';
import { setAnalyticsConsent } from '../lib/analytics-consent';
import { installMockPlausible, type PlausibleCall } from '../mocks/plausible';

/**
 * An error banner that reports `Error Displayed`, with the captured payload shown
 * underneath. Opening a story grants analytics consent in the Storybook origin.
 */
function ErrorDisplayedDemo({ errorType }: { errorType: ErrorType }) {
  const [calls, setCalls] = useState<PlausibleCall[]>([]);

  useEffect(() => {
    setAnalyticsConsent('granted');
    const mock = installMockPlausible();
    analytics.errorDisplayed({ journey: 'recipient', errorType, sourceScreen: 'storybook' });
    setCalls([...mock.calls]);
    return mock.restore;
  }, [errorType]);

  return (
    <div className="space-y-3">
      <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        Something went wrong: {errorType.replace(/_/g, ' ')}
      </div>
      <pre className="overflow-x-auto rounded bg-slate-100 p-3 text-xs text-slate-800">
        {calls.length ? JSON.stringify(calls, null, 2) : 'No event captured (is Do Not Track on?)'}
      </pre>
    </div>
  );
}

const meta: Meta<typeof ErrorDisplayedDemo> = {
  title: 'Analytics/Error Displayed',
  component: ErrorDisplayedDemo,
};

export default meta;

type Story = StoryObj<typeof ErrorDisplayedDemo>;

export const InvalidToken: Story = { args: { errorType: ERROR_TYPES.invalid_token } };
export const ExpiredToken: Story = { args: { errorType: ERROR_TYPES.expired_token } };
export const AlreadyClaimed: Story = { args: { errorType: ERROR_TYPES.already_claimed } };
export const InvalidWalletAddress: Story = { args: { errorType: ERROR_TYPES.invalid_wallet_address } };
export const TransactionFailed: Story = { args: { errorType: ERROR_TYPES.transaction_failed } };
export const NetworkUnavailable: Story = { args: { errorType: ERROR_TYPES.network_unavailable } };
export const WalletConnectionFailed: Story = { args: { errorType: ERROR_TYPES.wallet_connection_failed } };
export const Unknown: Story = { args: { errorType: ERROR_TYPES.unknown } };
