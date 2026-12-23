import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ClaimStatusCard } from './claim-status-card';
import { AccountStatus } from '@/lib/api/types';
import { analytics } from '@/lib/analytics';
import { PasskeyClaimError } from '@/lib/passkey-claim';

const mocks = vi.hoisted(() => ({
  flag: true,
  available: true,
  create: vi.fn(),
}));

vi.mock('@/components/rate-limit-banner', () => ({
  RateLimitBanner: ({ retryAfter }: { retryAfter: number | null }) => (
    <div data-testid="rate-limit-banner">retry: {String(retryAfter)}</div>
  ),
}));

vi.mock('@/components/chain-selector', () => ({
  ChainSelector: () => <div data-testid="chain-selector" />,
}));

vi.mock('@/lib/passkey-claim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/passkey-claim')>();
  return {
    ...actual,
    isPasskeyClaimFlagEnabled: () => mocks.flag,
    getPasskeyClaimConfig: () => ({
      rpcUrl: 'https://rpc.test',
      networkPassphrase: 'Test SDF Network ; September 2015',
      accountWasmHash: 'a'.repeat(64),
      webauthnVerifierAddress: 'C' + 'B'.repeat(55),
    }),
    isPasskeyClaimRuntimeAvailable: () => Promise.resolve(mocks.available),
    createPasskeySmartAccount: mocks.create,
  };
});

const VALID_G = 'G' + 'A'.repeat(55);
const VALID_C = 'C' + 'A'.repeat(55);
const TX_HASH = '8c32b57b8db8f21b260beb60b070380d2d20afd08e210c31f7010f11add6c0b9';

function setDestinationAddress(value: string) {
  fireEvent.change(screen.getByLabelText(/your stellar wallet address/i), {
    target: { value },
  });
}

describe('ClaimStatusCard passkey claims', () => {
  beforeEach(() => {
    mocks.flag = true;
    mocks.available = true;
    mocks.create.mockReset();
    vi.spyOn(analytics, 'passkeyAccountCreated').mockImplementation(() => {});
    vi.spyOn(analytics, 'passkeyClaimSubmitted').mockImplementation(() => {});
    vi.spyOn(analytics, 'claimSuccessViewed').mockImplementation(() => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  });

  it('keeps manual input G-only even when the passkey option is enabled', async () => {
    render(<ClaimStatusCard status={AccountStatus.PENDING_CLAIM} amountStroops="10000000" />);

    expect(
      await screen.findByRole('button', { name: /no wallet\? create one with a passkey/i }),
    ).toBeInTheDocument();

    setDestinationAddress(VALID_C);
    expect(screen.getByRole('button', { name: /claim now/i })).toBeDisabled();
    expect(screen.getByText(/enter a valid stellar public key/i)).toBeInTheDocument();
  });

  it('hides the option and shows a note when platform WebAuthn is unavailable', async () => {
    mocks.available = false;
    render(<ClaimStatusCard status={AccountStatus.PENDING_CLAIM} amountStroops="10000000" />);

    expect(
      await screen.findByText(/passkeys are not available in this browser/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /no wallet\? create one with a passkey/i }),
    ).not.toBeInTheDocument();
  });

  it('leaves the claim page unchanged when the feature flag is off', () => {
    mocks.flag = false;
    render(<ClaimStatusCard status={AccountStatus.PENDING_CLAIM} amountStroops="10000000" />);

    expect(
      screen.queryByRole('button', { name: /no wallet\? create one with a passkey/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/passkeys are not available/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/your stellar wallet address/i)).toBeInTheDocument();
  });

  it('creates a passkey account, replaces the input, and redeems to the C address', async () => {
    const user = userEvent.setup({ delay: null });
    const onClaim = vi.fn().mockResolvedValue(undefined);
    mocks.create.mockResolvedValue({ address: VALID_C });

    render(
      <ClaimStatusCard
        claimId="claim-token"
        status={AccountStatus.PENDING_CLAIM}
        amountStroops="10000000"
        assetCode="USDC"
        onClaim={onClaim}
      />,
    );

    await user.click(
      await screen.findByRole('button', { name: /no wallet\? create one with a passkey/i }),
    );

    expect(await screen.findByText(VALID_C)).toBeInTheDocument();
    expect(screen.queryByLabelText(/your stellar wallet address/i)).not.toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledWith('claim-token');
    expect(analytics.passkeyAccountCreated).toHaveBeenCalledWith({
      claimId: 'claim-token',
      assetType: 'USDC',
    });

    const claimButton = screen.getByRole('button', { name: /claim now/i });
    expect(claimButton).toBeEnabled();
    await user.click(claimButton);

    await waitFor(() => expect(onClaim).toHaveBeenCalledWith(VALID_C));
    expect(analytics.passkeyClaimSubmitted).toHaveBeenCalledWith({
      claimId: 'claim-token',
      assetType: 'USDC',
    });
  });

  it('shows a plain cancellation message and keeps the manual form usable', async () => {
    const user = userEvent.setup({ delay: null });
    mocks.create.mockRejectedValue(
      new PasskeyClaimError('cancelled', 'Passkey prompt was cancelled.'),
    );

    render(
      <ClaimStatusCard
        claimId="claim-token"
        status={AccountStatus.PENDING_CLAIM}
        amountStroops="10000000"
      />,
    );

    await user.click(
      await screen.findByRole('button', { name: /no wallet\? create one with a passkey/i }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(/passkey prompt was cancelled/i);
    expect(screen.getByLabelText(/your stellar wallet address/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /claim now/i })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: /no wallet\? create one with a passkey/i }),
    ).toBeEnabled();
  });

  it('shows a rate-limit message from a refused sponsorship', async () => {
    const user = userEvent.setup({ delay: null });
    mocks.create.mockRejectedValue(
      new PasskeyClaimError('rate_limited', 'Too many attempts.', 30),
    );

    render(
      <ClaimStatusCard
        claimId="claim-token"
        status={AccountStatus.PENDING_CLAIM}
        amountStroops="10000000"
      />,
    );

    await user.click(
      await screen.findByRole('button', { name: /no wallet\? create one with a passkey/i }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(/wait 30 seconds/i);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('renders the smart-account success card with address copy, links, amount, and safety notes', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ClaimStatusCard
        claimId="claim-token"
        status={AccountStatus.CLAIMED}
        amountStroops="1000000000"
        assetCode="XLM"
        claimedByMe
        sweepDestination={VALID_C}
        sweepTxHash={TX_HASH}
      />,
    );

    expect(screen.getByText(VALID_C)).toBeInTheDocument();
    expect(screen.getByText('100.00 XLM')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view smart account on stellar explorer/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/contract/${VALID_C}`,
    );
    expect(screen.getByRole('link', { name: /view transaction on stellar explorer/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${TX_HASH}`,
    );
    expect(screen.getByText(/testnet and unaudited/i)).toBeInTheDocument();
    expect(screen.getByText(/cannot recover your passkey/i)).toBeInTheDocument();
    expect(screen.getByText(/adding another signer.*not available/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /copy smart account address/i }));
    expect(await screen.findByRole('button', { name: /copy smart account address/i })).toHaveTextContent(
      'Copied',
    );
  });

  it('keeps the existing success card for G wallet destinations', () => {
    render(
      <ClaimStatusCard
        claimId="claim-token"
        status={AccountStatus.CLAIMED}
        claimedByMe
        sweepDestination={VALID_G}
        sweepTxHash={TX_HASH}
      />,
    );

    expect(screen.getByText(VALID_G)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /view smart account/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/about your smart account/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view transaction on stellar explorer/i })).toBeInTheDocument();
  });
});
