import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConnectStep } from './connect-step';

// Stub ChainSelector: tested separately.
vi.mock('@/components/chain-selector', () => ({
  ChainSelector: () => <div data-testid="chain-selector" />,
}));

const mockConnectVarial = vi.fn();
vi.mock('@/lib/wallet', () => ({
  connectVarial: () => mockConnectVarial(),
}));

const mockSignInWithWallet = vi.fn();
const mockSignOut = vi.fn();
vi.mock('@/lib/auth-client', () => ({
  signInWithWallet: (...args: unknown[]) => mockSignInWithWallet(...args),
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

describe('ConnectStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSignInWithWallet.mockResolvedValue({
      address: 'G' + 'B'.repeat(55),
      expiresAt: '2026-12-22T00:00:00.000Z',
    });
    mockSignOut.mockResolvedValue(undefined);
  });

  // ── Pre-connected (publicKey already set) ────────────────────────────────

  it('shows the connected wallet address when publicKey is provided', () => {
    const key = 'G' + 'A'.repeat(55);
    render(<ConnectStep publicKey={key} onConnected={vi.fn()} />);
    expect(screen.getByText('Wallet connected')).toBeInTheDocument();
    expect(screen.getByText(key)).toBeInTheDocument();
  });

  it('does not render the connect button when already connected', () => {
    render(<ConnectStep publicKey={'G' + 'A'.repeat(55)} onConnected={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /connect varial/i })).not.toBeInTheDocument();
  });

  // ── Disconnected state ───────────────────────────────────────────────────

  it('renders the connect button and chain selector when no publicKey', () => {
    render(<ConnectStep publicKey="" onConnected={vi.fn()} />);
    expect(screen.getByRole('button', { name: /connect varial wallet/i })).toBeInTheDocument();
    expect(screen.getByTestId('chain-selector')).toBeInTheDocument();
  });

  it('renders an Install Varial link pointing to the docs', () => {
    render(<ConnectStep publicKey="" onConnected={vi.fn()} />);
    const link = screen.getByRole('link', { name: /install varial/i });
    expect(link).toHaveAttribute('href', 'https://docs.varialwallet.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  // ── Successful connection ────────────────────────────────────────────────

  it('requires a sign-in step after Varial connects, then calls onConnected', async () => {
    const publicKey = 'G' + 'B'.repeat(55);
    mockConnectVarial.mockResolvedValue({ publicKey });
    const onConnected = vi.fn();
    const user = userEvent.setup();

    render(<ConnectStep publicKey="" onConnected={onConnected} />);
    await user.click(screen.getByRole('button', { name: /connect varial wallet/i }));

    expect(await screen.findByText(publicKey)).toBeInTheDocument();
    expect(mockSignInWithWallet).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /sign in with varial/i }));

    await waitFor(() => expect(onConnected).toHaveBeenCalledWith(publicKey));
    expect(mockSignInWithWallet).toHaveBeenCalledWith(publicKey);
  });

  it('does not continue and drops the session when sign-in fails', async () => {
    const publicKey = 'G' + 'D'.repeat(55);
    mockConnectVarial.mockResolvedValue({ publicKey });
    mockSignInWithWallet.mockRejectedValue(new Error('The wallet changed while signing in.'));
    const onConnected = vi.fn();
    const user = userEvent.setup();

    render(<ConnectStep publicKey="" onConnected={onConnected} />);
    await user.click(screen.getByRole('button', { name: /connect varial wallet/i }));
    await user.click(await screen.findByRole('button', { name: /sign in with varial/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/wallet changed/i);
    expect(onConnected).not.toHaveBeenCalled();
    expect(mockSignOut).toHaveBeenCalled();
  });

  it('shows "Connecting…" while the wallet request is in flight', async () => {
    let resolve!: (v: { publicKey: string }) => void;
    mockConnectVarial.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const user = userEvent.setup();

    render(<ConnectStep publicKey="" onConnected={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /connect varial wallet/i }));

    expect(await screen.findByRole('button', { name: /connecting…/i })).toBeDisabled();
    resolve({ publicKey: 'G' + 'C'.repeat(55) });
    expect(
      await screen.findByRole('button', { name: /sign in with varial/i }),
    ).toBeInTheDocument();
  });

  // ── Failed connection ────────────────────────────────────────────────────

  it('shows an error message when wallet connection fails', async () => {
    mockConnectVarial.mockRejectedValue(new Error('Varial not installed'));
    const user = userEvent.setup();

    render(<ConnectStep publicKey="" onConnected={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /connect varial wallet/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Varial not installed');
  });

  it('shows a generic fallback message for non-Error rejections', async () => {
    mockConnectVarial.mockRejectedValue('unexpected');
    const user = userEvent.setup();

    render(<ConnectStep publicKey="" onConnected={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /connect varial wallet/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/failed to connect wallet/i);
  });

  it('re-enables the button after a failed attempt', async () => {
    mockConnectVarial.mockRejectedValue(new Error('fail'));
    const user = userEvent.setup();

    render(<ConnectStep publicKey="" onConnected={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /connect varial wallet/i }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /connect varial wallet/i })).toBeEnabled(),
    );
  });
});
