'use client';

import { usdEquivalent } from '@/lib/xlm-price';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { SendFormState } from '../index';
import { useNfc } from '@/hooks/use-nfc';
import { BridgeletClient, RateLimitError } from '@/lib/create-bridgelet-client';
import {
  createEphemeralAccount,
  getAssetIssuer,
  type EphemeralAccount,
} from '@/lib/bridgelet';
import {
  FreighterSenderSigningError,
  toCreateAccountRequestWithFreighterSignature,
  tryFreighterSenderSigning,
} from '@/lib/freighter-sender-signing';
import {
  classifyAccountCreationError,
  AccountCreationErrorCode,
  type AccountCreationErrorInfo,
} from '@/lib/account-errors';
import { publicEnv, resolveAppUrl } from '@/lib/env';
import { FundingError, fundEphemeralAccount } from '@/lib/fund-ephemeral-account';
import { analytics } from '@/lib/analytics';
import { rememberClaimLink } from '@/lib/claim-links';

/**
 * Default claim window for accounts created from the send form.
 * CreateAccountRequest.expiresIn is required by the backend (min 3600,
 * max 2592000 seconds). This constant is kept as a fallback only;
 * the send form now lets the sender choose the expiry.
 */
const DEFAULT_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;
const MAX_RETRIES = 3;

const client = new BridgeletClient();

function classifyError(err: unknown): AccountCreationErrorInfo {
  if (err instanceof FreighterSenderSigningError) {
    return {
      code: AccountCreationErrorCode.INVALID_REQUEST,
      userMessage: err.message,
      retryable: err.code === 'USER_REJECTED',
      suggestion:
        err.code === 'SIGNER_MISMATCH'
          ? 'Reconnect the Freighter wallet that funds this payment, then try again.'
          : 'Approve the Freighter prompt, or go back and reconnect your wallet.',
    };
  }
  if (err instanceof FundingError) {
    return {
      code:
        err.code === 'SUBMIT_FAILED'
          ? AccountCreationErrorCode.STELLAR_CREATION_FAILURE
          : AccountCreationErrorCode.INVALID_REQUEST,
      userMessage: err.message,
      // The account already exists: retrying only re-sends the payment.
      retryable:
        err.code === 'USER_REJECTED' ||
        err.code === 'SUBMIT_FAILED' ||
        err.code === 'MISSING_TRUSTLINE' ||
        err.code === 'INSUFFICIENT_BALANCE',
      suggestion:
        err.code === 'SIGNER_MISMATCH'
          ? 'Reconnect the Freighter wallet you selected, then try again.'
          : err.code === 'MISSING_TRUSTLINE'
            ? 'Add a trustline for this asset in Freighter, then try again.'
            : err.code === 'INSUFFICIENT_BALANCE'
              ? 'Top up your wallet balance, then try again.'
              : err.code === 'UNSUPPORTED_ASSET'
                ? 'Go back and choose XLM.'
                : 'Try again: your claim link is kept until the payment goes through.',
    };
  }
  if (err instanceof RateLimitError) {
    return {
      code: AccountCreationErrorCode.RATE_LIMITED,
      userMessage: err.message,
      retryable: true,
      suggestion: 'Please wait before retrying.',
    };
  }
  return classifyAccountCreationError(err);
}

type ConfirmStepProps = {
  state: SendFormState;
  onBack: () => void;
};

type SubmitPhase =
  | 'idle'
  | 'preparing'
  | 'awaiting-freighter'
  | 'submitting'
  | 'funding'
  | 'success';

type EmailStatus = 'idle' | 'sending' | 'sent' | 'failed' | 'not-configured';

const STATUS_POLL_INTERVAL_MS = 3_000;
const STATUS_POLL_MAX_MS = 120_000;

/**
 * Account statuses that mean the sender's funding payment was seen on-chain and
 * the account was persisted as funded (§4.3 Payment Created). `initializing` and
 * `pending_payment` come before that point; `failed` means it never happened.
 */
const PAYMENT_PERSISTED_STATUSES: ReadonlySet<string> = new Set([
  'pending_claim',
  'claiming',
  'partial_sweep',
  'claimed',
]);

export function ConfirmStep({ state, onBack }: ConfirmStepProps) {
  const [submitPhase, setSubmitPhase] = useState<SubmitPhase>('idle');
  const [signingModeUsed, setSigningModeUsed] = useState<'freighter-client' | 'backend' | null>(
    null,
  );
  const [errorInfo, setErrorInfo] = useState<AccountCreationErrorInfo | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [claimUrl, setClaimUrl] = useState<string | null>(null);
  const [createdAccountId, setCreatedAccountId] = useState<string | null>(null);
  // Account created on the backend but not yet funded. Held so a failed/rejected
  // payment is retried WITHOUT creating a second account (the claim URL is only
  // ever returned once).
  const [pendingAccount, setPendingAccount] = useState<EphemeralAccount | null>(null);
  const [accountStatus, setAccountStatus] = useState<string | null>(null);
  const [emailStatus, setEmailStatus] = useState<EmailStatus>('idle');
  const { isSupported, writeUrl, isWriting, error: nfcError } = useNfc();
  // Timestamp of the sender's "Confirm & Send" intent, used to measure
  // Payment Confirmed → Payment Created latency.
  const confirmedAt = useRef<number | null>(null);
  // Guards against a double-click firing two account-creation requests before
  // the disabled state renders.
  const submitGuardRef = useRef(false);
  // Ensures the claim-link email is sent at most once per submission.
  const emailSentRef = useRef(false);
  // Ensures Payment Created is reported at most once per submission.
  const paymentCreatedRef = useRef(false);

  const submitting = submitPhase !== 'idle' && submitPhase !== 'success';

  // §4.4 Payment Success Viewed: fires once when the success screen with the claim link renders.
  const successViewedRef = useRef(false);
  useEffect(() => {
    if (submitPhase !== 'success' || !createdAccountId || successViewedRef.current) return;
    successViewedRef.current = true;
    analytics.paymentSuccessViewed({ claimId: createdAccountId, assetType: state.assetCode });
  }, [submitPhase, createdAccountId, state.assetCode]);

  useEffect(() => {
    analytics.paymentConfirmationViewed({
      assetType: state.assetCode,
      expiryDays: state.expiresInHours / 24,
    });
  }, [state.assetCode, state.expiresInHours]);

  function buildCreateAccountPayload() {
    return {
      fundingSource: state.publicKey,
      recovery_address: state.publicKey,
      amount: state.amountXlm,
      asset_code: state.assetCode !== 'XLM' ? state.assetCode : undefined,
      // Issued assets (e.g. USDC) need the per-network issuer so the backend can
      // establish the ephemeral account's trustline and fund the right asset.
      asset_issuer: state.assetCode !== 'XLM' ? getAssetIssuer(state.assetCode) : undefined,
      expiresIn: state.expiresIn || DEFAULT_EXPIRES_IN_SECONDS,
      metadata: {
        recipientName: state.recipientName || undefined,
        recipientEmail: state.recipientEmail || undefined,
        memo: state.memo || undefined,
      },
    };
  }

  async function executeCreateAccount(attempt: number) {
    setSubmitPhase('preparing');
    setErrorInfo(null);
    setRetryAfter(null);
    try {
      let account = pendingAccount;

      if (!account) {
        const payload = buildCreateAccountPayload();

        setSubmitPhase('awaiting-freighter');
        const signing = await tryFreighterSenderSigning(client, payload);

        setSubmitPhase('submitting');
        if (signing.mode === 'freighter-client') {
          account = await createEphemeralAccount(
            toCreateAccountRequestWithFreighterSignature(payload, signing.signed),
          );
          setSigningModeUsed('freighter-client');
        } else {
          account = await createEphemeralAccount(payload);
          setSigningModeUsed('backend');
        }

        setPendingAccount(account);
      }

      const claimLink = account.claimUrl;
      if (!claimLink) {
        throw new Error(
          'Account was created but no claim link was returned. Please contact support.',
        );
      }

      // The backend only provisions the ephemeral account (status: pending_payment).
      // The sender's money moves here, as a Stellar payment to account.publicKey.
      setSubmitPhase('funding');
      await fundEphemeralAccount({
        from: state.publicKey,
        to: account.publicKey,
        amount: state.amountXlm,
        assetCode: state.assetCode,
        assetIssuer:
          state.assetCode !== 'XLM' ? getAssetIssuer(state.assetCode) : undefined,
      });
      setAccountStatus('pending_payment');
      void pollAccountStatus(account.accountId, claimLink);

      rememberClaimLink(account.accountId, claimLink);
      setClaimUrl(claimLink);
      setCreatedAccountId(account.accountId);
      setSubmitPhase('success');
      // §4.3 Payment Created is NOT fired here: the funding payment has been
      // submitted, but the backend has not yet seen it and persisted the account
      // as claimable. pollAccountStatus() fires it once that has happened.
      analytics.paymentDetailsViewed({ claimId: account.accountId, claimStatus: 'unclaimed' });
    } catch (err) {
      const info = classifyError(err);
      // §4.3 Payment Creation Failed: the Stellar transaction itself failed after the sender
      // signed. A rejected signature, a wrong signer, a missing trustline or a low balance
      // never reached the chain, so they are not reported here (they surface as Error Displayed).
      if (info.code === AccountCreationErrorCode.STELLAR_CREATION_FAILURE) {
        analytics.paymentCreationFailed({
          assetType: state.assetCode,
          errorCode: err instanceof FundingError ? err.code : info.code,
        });
      } else {
        analytics.paymentCreationFailed({
          assetType: state.assetCode,
          errorCode: info.code,
          errorType: info.kind === 'rate_limit' ? 'rate_limited' : info.kind === 'network' ? 'network_error' : 'unknown',
        });
      }
      setErrorInfo(info);
      if (err instanceof RateLimitError) {
        setRetryAfter(err.retryAfter);
      } else {
        setRetryAfter(null);
      }
      setRetryCount(attempt);
      setSubmitPhase('idle');
      submitGuardRef.current = false;
    }
  }

  // The backend's payment monitor polls Horizon every ~30s and moves the account
  // pending_payment -> pending_claim once it sees the payment. Until then a claim
  // attempt is rejected ("not funded"), so surface the state to the sender.
  async function pollAccountStatus(accountId: string, claimLink: string) {
    const deadline = Date.now() + STATUS_POLL_MAX_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, STATUS_POLL_INTERVAL_MS));
      try {
        const latest = await client.getAccount(accountId);
        setAccountStatus(latest.status);
        if (PAYMENT_PERSISTED_STATUSES.has(latest.status)) {
          reportPaymentCreated(accountId);
        }
        // Email the claim link once the payment is confirmed and the link is
        // actually claimable. Never blocks the success screen.
        if (latest.status === 'pending_claim' && state.recipientEmail.trim()) {
          void sendClaimEmail(claimLink);
        }
        if (latest.status !== 'pending_payment' && latest.status !== 'initializing') return;
      } catch {
        // transient: keep polling until the deadline
      }
    }
  }

  /**
   * §4.3 Payment Created (funnel stage 6, conversion complete). Fired only when
   * the backend reports the account as funded and persisted, which is the
   * frontend's view of the `account.created` webhook. A signed or submitted
   * transaction is not enough. Fires at most once per submission; `track()`
   * also deduplicates on `claim_id` (§9.4).
   */
  function reportPaymentCreated(accountId: string) {
    if (paymentCreatedRef.current) return;
    paymentCreatedRef.current = true;
    analytics.paymentCreated({
      claimId: accountId,
      assetType: state.assetCode,
      expiryDays: state.expiresInHours / 24,
      confirmationTimeMs: confirmedAt.current != null ? Date.now() - confirmedAt.current : 0,
      amountUsdEquiv: usdEquivalent(Number(state.amountXlm), state.assetCode),
    });
  }

  async function sendClaimEmail(claimLink: string) {
    if (emailSentRef.current) return;
    emailSentRef.current = true;
    setEmailStatus('sending');
    try {
      const res = await fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claimUrl: claimLink,
          recipientEmail: state.recipientEmail.trim(),
          recipientName: state.recipientName.trim() || undefined,
          amount: state.amountXlm,
          assetCode: state.assetCode,
        }),
      });
      if (res.ok) {
        setEmailStatus('sent');
      } else if (res.status === 501) {
        setEmailStatus('not-configured');
      } else {
        setEmailStatus('failed');
      }
    } catch {
      setEmailStatus('failed');
    }
  }

  function handleConfirm() {
    if (submitGuardRef.current) return;
    submitGuardRef.current = true;
    confirmedAt.current = Date.now();
    analytics.paymentConfirmed({
      assetType: state.assetCode,
      expiryDays: state.expiresInHours / 24,
      walletType: 'Freighter',
    });
    executeCreateAccount(1);
  }

  function handleRetry() {
    if (submitGuardRef.current) return;
    const nextAttempt = retryCount + 1;
    if (nextAttempt > MAX_RETRIES) return;
    submitGuardRef.current = true;
    executeCreateAccount(nextAttempt);
  }

  async function handleCopy() {
    if (!claimUrl || !createdAccountId) return;
    try {
      await navigator.clipboard.writeText(claimUrl);
      analytics.claimLinkCopied({ claimId: createdAccountId, copyLocation: 'success_screen' });
    } catch {
      // Clipboard API unavailable: no-op.
    }
  }

  function handleWhatsAppShare() {
    if (!createdAccountId) return;
    analytics.claimLinkShared({ claimId: createdAccountId, shareMethod: 'whatsapp' });
  }

  function submittingLabel(): string {
    if (submitPhase === 'awaiting-freighter') return 'Waiting for Freighter…';
    if (submitPhase === 'preparing') return 'Preparing transaction…';
    if (submitPhase === 'funding') return 'Approve the payment in Freighter…';
    return 'Sending…';
  }

  if (submitPhase === 'success') {
    const resolvedAppUrl = resolveAppUrl();
    const claimLink = claimUrl || (resolvedAppUrl ? `${resolvedAppUrl}/claim` : '');
    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(`Here is your payment claim link via Bridgelet: ${claimLink}`)}`;

    return (
      <div
        role="status"
        aria-live="polite"
        className="rounded-lg border border-green-200 bg-green-50 px-4 py-4 space-y-3 dark:border-green-800 dark:bg-green-950"
      >
        <p className="font-medium text-green-800 dark:text-green-200">Payment sent!</p>
        <p className="mt-1 text-sm text-green-700 dark:text-green-300">
          Share the claim link below with the recipient. It expires in{' '}
          {formatExpiryLabel(state.expiresIn)}.
        </p>
        {accountStatus === 'pending_payment' && (
          <p role="status" className="text-xs text-green-700 dark:text-green-300">
            Confirming your payment on the network: the link becomes claimable in about a
            minute.
          </p>
        )}
        {accountStatus === 'pending_claim' && (
          <p role="status" className="text-xs font-medium text-green-800 dark:text-green-200">
            Payment confirmed: the link is ready to claim.
          </p>
        )}

        {state.recipientEmail.trim() && emailStatus !== 'idle' && (
          <p
            role="status"
            aria-live="polite"
            className={`text-xs ${
              emailStatus === 'sent'
                ? 'font-medium text-green-800 dark:text-green-200'
                : emailStatus === 'sending'
                  ? 'text-green-700 dark:text-green-300'
                  : 'text-amber-700 dark:text-amber-300'
            }`}
          >
            {emailStatus === 'sending' &&
              `Emailing the claim link to ${state.recipientEmail.trim()}…`}
            {emailStatus === 'sent' &&
              `Claim link emailed to ${state.recipientEmail.trim()}.`}
            {emailStatus === 'failed' &&
              'Email could not be sent: share the link manually below.'}
            {emailStatus === 'not-configured' &&
              'Email is not configured: share the link manually below.'}
          </p>
        )}

        {claimUrl && (
          <div className="mt-2 flex min-w-0 flex-col gap-2">
            <p className="break-all text-sm text-green-700 dark:text-green-300">
              Send the recipient this link:{' '}
              <a
                href={claimUrl}
                data-testid="claim-link"
                className="break-all font-medium underline underline-offset-2 hover:text-green-900 dark:hover:text-green-100"
              >
                {claimUrl}
              </a>
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center rounded-lg bg-green-700 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-green-800 dark:bg-green-600 dark:hover:bg-green-500"
              >
                Copy link
              </button>
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleWhatsAppShare}
                className="inline-flex items-center rounded-lg border border-green-700 px-3 py-1.5 text-xs font-medium text-green-800 transition hover:bg-green-100 dark:border-green-600 dark:text-green-300 dark:hover:bg-green-900"
              >
                Share on WhatsApp
              </a>
            </div>
          </div>
        )}
        
        {isSupported && claimUrl && (
          <div className="border-t border-green-200 pt-4 dark:border-green-800">
            <button
              onClick={() => writeUrl(claimUrl)}
              disabled={isWriting}
              className="inline-flex items-center rounded-lg bg-green-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-green-800 disabled:opacity-60 dark:bg-green-600 dark:hover:bg-green-500"
            >
              <svg className="mr-2 h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                />
              </svg>
              {isWriting ? 'Ready to tap... hold tag to back of phone' : 'Write to NFC Tag'}
            </button>
            {nfcError && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{nfcError}</p>}
          </div>
        )}

        <div className="border-t border-green-200 pt-3 dark:border-green-800">
          <Link
            href="/send/history"
            className="text-xs font-medium text-green-800 underline underline-offset-2 hover:text-green-900 dark:text-green-300 dark:hover:text-green-100"
          >
            View all sent payments →
          </Link>
        </div>
      </div>
    );
  }

  const canRetry = errorInfo !== null && errorInfo.retryable && retryCount < MAX_RETRIES;

  const supportEmail = publicEnv.NEXT_PUBLIC_SUPPORT_EMAIL;

  return (
    <div className="space-y-4">
      <dl className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="flex justify-between py-1.5">
          <dt className="font-medium text-slate-700 dark:text-slate-300">From wallet</dt>
          <dd className="max-w-[56%] break-all text-right font-mono text-xs text-slate-600 dark:text-slate-400">
            {state.publicKey}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="font-medium text-slate-700 dark:text-slate-300">Recipient</dt>
          <dd className="text-slate-600 dark:text-slate-400">
            {[state.recipientName, state.recipientEmail].filter(Boolean).join(', ') ||
              'Not specified'}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="font-medium text-slate-700 dark:text-slate-300">Amount</dt>
          <dd className="text-slate-600 dark:text-slate-400">
            {state.amountXlm} {state.assetCode}
          </dd>
        </div>
        {state.memo && (
          <div className="flex justify-between py-1.5">
            <dt className="font-medium text-slate-700 dark:text-slate-300">Memo</dt>
            <dd className="text-slate-600 dark:text-slate-400">{state.memo}</dd>
          </div>
        )}
        <div className="flex justify-between py-1.5">
          <dt className="font-medium text-slate-700 dark:text-slate-300">Signing</dt>
          <dd className="text-slate-600 dark:text-slate-400">Freighter (experimental) with backend fallback</dd>
        </div>
      </dl>

      {errorInfo && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-950">
          <div className="flex items-start">
            <svg
              className="mr-2 h-5 w-5 shrink-0 text-red-600 dark:text-red-400"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z"
              />
            </svg>
            <div className="flex-1">
              <p className="text-sm font-medium text-red-800 dark:text-red-300">{errorInfo.userMessage}</p>
              <p className="mt-1 text-sm text-red-700 dark:text-red-400">{errorInfo.suggestion}</p>
              {retryAfter !== null && (
                <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                  Please wait {retryAfter} second{retryAfter !== 1 ? 's' : ''} before retrying.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="flex gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={submitting}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
        >
          Back
        </button>
        {errorInfo && canRetry ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={submitting}
            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-red-800 disabled:opacity-60 dark:bg-red-600 dark:hover:bg-red-500"
          >
            {submitting ? submittingLabel() : `Try Again (${MAX_RETRIES - retryCount} left)`}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-60 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {submitting ? submittingLabel() : 'Confirm & Send'}
          </button>
        )}
      </div>

      {errorInfo && retryCount >= MAX_RETRIES && supportEmail && (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Still having trouble?{' '}
          <a
            href={`mailto:${supportEmail}`}
            className="font-medium text-red-700 underline hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
          >
            Contact support
          </a>
          .
        </p>
      )}
    </div>
  );
}

function formatExpiryLabel(seconds: number): string {
  const days = Math.round(seconds / (24 * 60 * 60));
  if (days === 1) return '24 hours';
  if (days < 7) return `${days} days`;
  if (days === 7) return '7 days';
  if (days === 30) return '30 days';
  return `${days} days`;
}
