import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SendHistory } from './send-history';
import { listEphemeralAccounts, rotateClaimLink, type AccountStatus } from '@/lib/bridgelet';
import { BridgeletApiError } from '@/lib/create-bridgelet-client';
import { analytics } from '@/lib/analytics';

vi.mock('@/lib/bridgelet', () => ({
  listEphemeralAccounts: vi.fn(),
  rotateClaimLink: vi.fn(),
  listAccountEvents: vi.fn(),
}));

vi.mock('@/lib/analytics', () => ({
  analytics: {
    claimLinkCopied: vi.fn(),
    claimLinkShared: vi.fn(),
  },
}));

const listMock = vi.mocked(listEphemeralAccounts);
const rotateMock = vi.mocked(rotateClaimLink);
const claimLinkCopiedMock = vi.mocked(analytics.claimLinkCopied);

function account(id: string, status: AccountStatus = 'pending_claim') {
  return {
    accountId: id,
    publicKey: 'G1',
    claimUrl: null,
    amount: '10.0000000',
    asset: 'XLM',
    status,
    expiresAt: '2026-11-10T00:00:00.000Z',
    createdAt: '2026-11-03T00:00:00.000Z',
  };
}

describe('SendHistory (#956)', () => {
  beforeEach(() => {
    listMock.mockReset();
    rotateMock.mockReset();
    claimLinkCopiedMock.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('renders rows from the { accounts, total } response', async () => {
    listMock.mockResolvedValue({ accounts: [account('a1'), account('a2')], total: 2 });

    render(<SendHistory />);

    expect((await screen.findAllByText('10.0000000 XLM')).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('never renders the app-wide claimUrl from the accounts response', async () => {
    listMock.mockResolvedValue({
      accounts: [
        {
          ...account('a1'),
          claimUrl: 'https://app.example/claim/another-senders-token',
        },
      ],
      total: 1,
    });

    render(<SendHistory />);

    await screen.findByText('10.0000000 XLM');
    expect(screen.queryByText(/another-senders-token/i)).not.toBeInTheDocument();
  });

  it('mints a fresh claim link on demand and copies it', async () => {
    const claimUrl = 'https://app.example/claim/fresh-token';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    rotateMock.mockResolvedValue({ claimUrl });
    listMock.mockResolvedValue({ accounts: [account('a1', 'pending_claim')], total: 1 });

    render(<SendHistory />);

    await userEvent.click(await screen.findByRole('button', { name: /get new link/i }));
    expect(rotateMock).toHaveBeenCalledWith('a1');

    const link = await screen.findByTestId('recovered-claim-link-a1');
    expect(link).toHaveAttribute('href', claimUrl);
    expect(screen.getByText(/old link no longer works/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /share on whatsapp/i })).toHaveAttribute(
      'href',
      expect.stringContaining(encodeURIComponent(claimUrl)),
    );
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    await userEvent.click(screen.getByRole('button', { name: /copy link/i }));

    expect(writeText).toHaveBeenCalledWith(claimUrl);
    expect(screen.getByRole('button', { name: /copied/i })).toBeInTheDocument();
    expect(claimLinkCopiedMock).toHaveBeenCalledWith({
      claimId: 'a1',
      copyLocation: 'dashboard_detail',
    });
  });

  it('offers a new link while the payment is still confirming', async () => {
    listMock.mockResolvedValue({ accounts: [account('a1', 'pending_payment')], total: 1 });

    render(<SendHistory />);

    expect(await screen.findByRole('button', { name: /get new link/i })).toBeInTheDocument();
  });

  it('does not offer a new link after the payment is claimed', async () => {
    listMock.mockResolvedValue({ accounts: [account('a1', 'claimed')], total: 1 });

    render(<SendHistory />);

    await screen.findByText('10.0000000 XLM');
    expect(screen.queryByRole('button', { name: /get new link/i })).not.toBeInTheDocument();
  });

  it.each(['initializing', 'claiming', 'partial_sweep', 'expired', 'failed'] as AccountStatus[])(
    'hides Get new link for %s payments',
    async (status) => {
      listMock.mockResolvedValue({ accounts: [account('a1', status)], total: 1 });

      render(<SendHistory />);

      await screen.findByText('10.0000000 XLM');
      expect(screen.queryByRole('button', { name: /get new link/i })).not.toBeInTheDocument();
    },
  );

  it('shows the empty state when there are no accounts', async () => {
    listMock.mockResolvedValue({ accounts: [], total: 0 });

    render(<SendHistory />);

    expect(await screen.findByText(/no sent payments to show yet/i)).toBeInTheDocument();
  });

  it('uses total to enable Next only when more pages exist', async () => {
    listMock.mockResolvedValueOnce({
      accounts: Array.from({ length: 10 }, (_, i) => account(`a${i}`)),
      total: 12,
    });
    listMock.mockResolvedValueOnce({ accounts: [account('last-1'), account('last-2')], total: 12 });

    render(<SendHistory />);

    const next = await screen.findByRole('button', { name: /next/i });
    await waitFor(() => expect(next).toBeEnabled());

    await userEvent.click(next);

    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith({ limit: 10, offset: 10 }));
    await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).toBeDisabled());
  });

  it('shows the in-page error panel for a malformed response', async () => {
    listMock.mockResolvedValue({
      accounts: null as unknown as ReturnType<typeof account>[],
      total: 1,
    });

    render(<SendHistory />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/malformed/i);
  });

  it('shows the in-page error panel when the request fails', async () => {
    listMock.mockRejectedValue(new Error('Network down'));

    render(<SendHistory />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Network down');
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('shows a sign-in action when the session has expired', async () => {
    listMock.mockRejectedValue(
      new BridgeletApiError({ error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }, 401),
    );

    render(<SendHistory />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/session has expired/i);
    expect(screen.getByRole('link', { name: /sign in again/i })).toHaveAttribute('href', '/send');
  });

  it('renders a stable error state for a missing payment list', async () => {
    listMock.mockRejectedValue(
      new BridgeletApiError({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404),
    );

    render(<SendHistory />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't find your payments/i);
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('shows a sign-in action when claim-link rotation returns 401', async () => {
    listMock.mockResolvedValue({ accounts: [account('a1')], total: 1 });
    rotateMock.mockRejectedValue(
      new BridgeletApiError({ error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }, 401),
    );

    render(<SendHistory />);

    await userEvent.click(await screen.findByRole('button', { name: /get new link/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/session has expired/i);
    expect(screen.getByRole('link', { name: /sign in again/i })).toHaveAttribute('href', '/send');
  });

  it('handles a missing payment during claim-link rotation without crashing', async () => {
    listMock.mockResolvedValue({ accounts: [account('a1')], total: 1 });
    rotateMock.mockRejectedValue(
      new BridgeletApiError({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404),
    );

    render(<SendHistory />);

    await userEvent.click(await screen.findByRole('button', { name: /get new link/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be found/i);
    expect(screen.getByRole('button', { name: /get new link/i })).toBeInTheDocument();
  });
});
