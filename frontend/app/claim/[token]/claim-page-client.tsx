'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { ClaimStatusCard } from '@/components/claim-status-card';
import { AccountStatus } from '@/lib/api/types';
import { BridgeletClient } from '@/lib/api/client';
import { ClaimView, loadClaimView, markTokenClaimed } from '@/lib/claim-view';
import { submitClaimWithRetry, pollClaimStatus } from '@/lib/claim-retry';
import { ClaimError, claimErrorCodeFromApiCode, getClaimErrorMessage } from '@/lib/claim-errors';
import { stroopsToXlm, usdEquivalent } from '@/lib/xlm-price';
import { analytics, daysRemainingUntil, type ClaimEntryChannel } from '@/lib/analytics';

interface ClaimPageClientProps {
  token: string;
  supportEmail: string;
  initialView?: ClaimView;
}

const client = new BridgeletClient();

/**
 * Best-guess referral channel for a claim link, derived from URL campaign
 * parameters or the document referrer. Mirrors the `entry_channel` values
 * documented in `docs/analytics-spec.md` §5.1.
 */
function claimEntryChannel(): ClaimEntryChannel {
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 'unknown';
    const params = new URLSearchParams(window.location.search);
    const flagged = (
      params.get('channel') ??
      params.get('src') ??
      params.get('utm_source') ??
      ''
    ).toLowerCase();
    if (flagged.includes('whatsapp') || flagged.includes('wa')) return 'whatsapp';
    if (flagged.includes('mail') || flagged.includes('email')) return 'email';
    if (flagged.includes('sms') || flagged.includes('text')) return 'sms';
    const referrer = document.referrer;
    if (referrer) {
      const host = new URL(referrer).hostname.toLowerCase();
      if (host.includes('whatsapp') || host.includes('wa.me')) return 'whatsapp';
      if (host.includes('mail') || host.includes('gmail') || host.includes('yahoo')) return 'email';
      if (host.includes('sms') || host.includes('text')) return 'sms';
    }
    return 'direct';
  } catch {
    return 'unknown';
  }
}

export function ClaimPageClient({ token, supportEmail, initialView }: ClaimPageClientProps) {
  const [view, setView] = useState<ClaimView | null>(initialView ?? null);
  const [loadError, setLoadError] = useState(false);
  // Track whether a submission is currently in-flight or being polled.
  const submissionInFlight = useRef(false);
  // Whether the Error Displayed event has already been fired for the load-error
  // surface to avoid re-firing on re-renders.
  const loadErrorFiredRef = useRef(false);
  // Counts how many claim-submit attempts the recipient has made on this session,
  // used for `Claim Failed.attempt_number` (§5.3).
  const attemptNumberRef = useRef(0);
  // Timestamp of the most recent claim-submit intent, used for
  // `Claim Succeeded.sweep_duration_ms` (§5.3).
  const submittedAtRef = useRef(0);

  useEffect(() => {
    // Funnel start: fire immediately on open, before token verification.
    analytics.claimPageOpened({ claimId: token, entryChannel: claimEntryChannel() });

    let cancelled = false;
    const verifiedAt = Date.now();
    loadClaimView(token)
      .then((result) => {
        if (cancelled) return;
        setView(result);
        if (result.status === AccountStatus.PENDING_CLAIM) {
          analytics.claimVerified({
            claimId: token,
            assetType: result.assetCode,
            expiryDaysRemaining: result.expiresAt
              ? daysRemainingUntil(result.expiresAt)
              : undefined,
            verificationTimeMs: Date.now() - verifiedAt,
          });
          // The review/confirm claim screen is this panel (§5.3).
          analytics.claimConfirmationViewed({ claimId: token, assetType: result.assetCode });
        } else if (result.status === AccountStatus.CLAIMED) {
          // Token is valid but the funds were already swept (§6 `already_claimed`).
          analytics.errorDisplayed({
            journey: 'recipient',
            claimId: token,
            errorType: 'already_claimed',
            errorCode: 'ALREADY_CLAIMED',
            sourceScreen: 'claim_landing',
          });
        } else if (result.status === AccountStatus.EXPIRED) {
          // Error surface: expired-token landing panel (`docs/analytics-spec.md` §6).
          analytics.errorDisplayed({
            journey: 'recipient',
            claimId: token,
            errorType: 'expired_token',
            errorCode: result.loadErrorCode ?? 'TOKEN_EXPIRED',
            sourceScreen: 'claim_landing',
          });
        } else if (
          result.status === AccountStatus.FAILED &&
          result.loadErrorCode === 'TOKEN_NOT_FOUND'
        ) {
          // Error surface: malformed/unknown claim link (`docs/analytics-spec.md` §6).
          analytics.errorDisplayed({
            journey: 'recipient',
            claimId: token,
            errorType: 'invalid_token',
            errorCode: result.loadErrorCode,
            sourceScreen: 'claim_landing',
          });
        } else if (result.status === AccountStatus.FAILED) {
          // Unclassified claim-load failure (§6 `unknown`).
          analytics.errorDisplayed({
            journey: 'recipient',
            claimId: token,
            errorType: 'unknown',
            errorCode: 'CLAIM_LOAD_FAILED',
            sourceScreen: 'claim_landing',
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
          // Cannot reach the Bridgelet API or Stellar network (§6 `network_unavailable`).
          analytics.errorDisplayed({
            journey: 'recipient',
            claimId: token,
            errorType: 'network_unavailable',
            errorCode: 'API_UNREACHABLE',
            sourceScreen: 'claim_landing',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // §6 Error Displayed: fires once when the load-error panel becomes visible.
  useEffect(() => {
    if (loadError && !loadErrorFiredRef.current) {
      loadErrorFiredRef.current = true;
      analytics.errorDisplayed({
        journey: 'recipient',
        claimId: token,
        errorType: 'unknown',
        errorCode: 'CLAIM_LOAD_FAILED',
        sourceScreen: 'claim_page',
      });
    }
  }, [loadError, token]);

  /**
   * Background poll: after an ambiguous submission, periodically check
   * the claim status and update the view when it resolves.
   */
  const startBackgroundPoll = useCallback(
    (destinationAddress: string) => {
      let cancelled = false;

      async function poll() {
        const deadline = Date.now() + 60_000; // max 60s total poll
        while (!cancelled && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 3_000));
          if (cancelled) return;

          try {
            const pollResult = await pollClaimStatus(client, token, {
              pollTimeoutMs: 5_000,
              pollIntervalMs: 2_000,
            });

            if (cancelled) return;

            if (
              pollResult.status === AccountStatus.CLAIMED ||
              pollResult.status === AccountStatus.PARTIAL_SWEEP
            ) {
              markTokenClaimed(token);
              // Sweep confirmed on-chain via background poll (§5.3).
              analytics.claimSucceeded({
                claimId: token,
                assetType: view?.assetCode,
                sweepDurationMs: Math.max(0, Date.now() - submittedAtRef.current),
                amountUsdEquiv: view?.amountStroops
                  ? usdEquivalent(stroopsToXlm(view.amountStroops), view.assetCode)
                  : undefined,
              });
              setView((prev) => ({
                ...(prev ?? { status: AccountStatus.CLAIMED }),
                status: pollResult.status,
                claimedByMe: true,
                sweepDestination: destinationAddress,
                sweepAmountStroops: prev?.amountStroops,
              }));
              return;
            }

            if (
              pollResult.status === AccountStatus.FAILED ||
              pollResult.status === AccountStatus.EXPIRED
            ) {
              setView((prev) => ({
                ...(prev ?? { status: AccountStatus.FAILED }),
                status: pollResult.status,
              }));
              return;
            }
          } catch {
            // Keep polling on errors.
          }
        }
      }

      poll();

      return () => {
        cancelled = true;
      };
    },
    [token, view?.assetCode],
  );

  /**
   * Submit the claim with bounded retry and double-submit prevention.
   *
   * On success: updates the view to CLAIMED/PARTIAL_SWEEP.
   * On ambiguous failure: polls status instead of resubmitting.
   * On retryable failure: throws a ClaimError with retryable=true so the
   *   UI can offer a "Try again" button.
   * On terminal failure: throws a ClaimError with retryable=false.
   */
  const handleClaim = useCallback(
    async (destinationAddress: string) => {
      analytics.claimCtaClicked({ claimId: token, assetType: view?.assetCode });
      if (submissionInFlight.current) {
        // Guard: prevent concurrent submissions for the same token.
        throw new ClaimError('NETWORK_ERROR', 'A claim is already being processed. Please wait.');
      }
      submissionInFlight.current = true;
      const currentAttempt = ++attemptNumberRef.current;
      submittedAtRef.current = Date.now();
      // Recipient submitted the claim (intent only, pre-chain-confirmation) (§5.3).
      analytics.claimSubmitted({ claimId: token, assetType: view?.assetCode });

      try {
        const result = await submitClaimWithRetry(client, token, destinationAddress, {
          // A failing claim makes exactly one request; the explicit "Try again"
          // button is the only thing that re-submits.
          maxAttempts: 1,
          pollTimeoutMs: 30_000,
          pollIntervalMs: 2_000,
        });

        switch (result.outcome.kind) {
          case 'success': {
            // Sweep confirmed -- update view.
            markTokenClaimed(token);
            const resp = result.outcome.response;
            // Sweep transaction confirmed on-chain (§5.3 primary conversion event).
            analytics.claimSucceeded({
              claimId: token,
              assetType: view?.assetCode,
              sweepDurationMs: Math.max(0, Date.now() - submittedAtRef.current),
              amountUsdEquiv: view?.amountStroops
                ? usdEquivalent(stroopsToXlm(view.amountStroops), view.assetCode)
                : undefined,
            });
            analytics.claimSuccessViewed({ claimId: token, assetType: view?.assetCode });
            setView((prev) => ({
              ...(prev ?? { status: AccountStatus.CLAIMED }),
              status: resp.isPartial ? AccountStatus.PARTIAL_SWEEP : AccountStatus.CLAIMED,
              sweepNote: resp.message,
              claimedByMe: true,
              sweepDestination: destinationAddress,
              sweepTxHash: resp.txHash,
              sweepAmountStroops: prev?.amountStroops,
            }));
            return;
          }

          case 'alreadyClaimed': {
            // Token was already claimed (possibly by this session earlier).
            markTokenClaimed(token);
            setView((prev) => ({
              ...(prev ?? { status: AccountStatus.CLAIMED }),
              status: AccountStatus.CLAIMED,
              claimedByMe: true,
              sweepDestination: destinationAddress,
            }));
            return;
          }

          case 'safeToRetry': {
            // The request never reached the server. Safe to retry.
            // §5.3 Claim Failed: network_error, safe-to-retry path.
            analytics.claimFailed({
              claimId: token,
              assetType: view?.assetCode,
              errorCode: 'SUBMISSION_FAILED_RETRYABLE',
              errorType: 'network_error',
              attemptNumber: currentAttempt,
            });
            analytics.errorDisplayed({
              journey: 'recipient',
              claimId: token,
              errorType: 'network_unavailable',
              errorCode: 'SUBMISSION_FAILED_RETRYABLE',
              sourceScreen: 'claim_landing',
            });
            throw new ClaimError(
              'SUBMISSION_FAILED_RETRYABLE',
              'Your claim could not be sent right now. Please try again -- this is safe and will not cause any problems.',
              true,
            );
          }

          case 'ambiguous': {
            // Submission may or may not have been received. We already polled
            // inside submitClaimWithRetry. If we are still here, the poll
            // timed out or the status is still processing.
            //
            // Kick off a background poll and update the view when it resolves.
            startBackgroundPoll(destinationAddress);
            throw new ClaimError(
              'SUBMISSION_TIMEOUT',
              'Your claim is taking longer than expected due to network congestion. We are checking on it -- please wait a moment.',
              false,
            );
          }

          case 'terminal': {
            // Explicit rejection -- do not retry.
            const apiErr = result.outcome.error;
            // Map the backend's machine-readable code to a specific message
            // (e.g. DESTINATION_NOT_FUNDED, SWEEP_CONTRACT_FAILED) so the user
            // is told exactly what is wrong instead of a generic failure.
            const mappedCode = claimErrorCodeFromApiCode(apiErr?.code);
            const userMessage = mappedCode
              ? getClaimErrorMessage(mappedCode, view?.assetCode)
              : (apiErr?.message ?? getClaimErrorMessage('SUBMISSION_FAILED_FINAL'));
            // §5.3 Claim Failed: transaction_failed, terminal rejection path.
            analytics.claimFailed({
              claimId: token,
              assetType: view?.assetCode,
              errorCode: apiErr?.code ?? apiErr?.message ?? 'unknown',
              errorType: 'transaction_failed',
              attemptNumber: currentAttempt,
            });
            analytics.errorDisplayed({
              journey: 'recipient',
              claimId: token,
              errorType: 'transaction_failed',
              errorCode:
                apiErr?.code ??
                (apiErr?.statusCode != null ? String(apiErr.statusCode) : 'unknown'),
              sourceScreen: 'claim_landing',
            });
            throw new ClaimError(mappedCode ?? 'SUBMISSION_FAILED_FINAL', userMessage, false);
          }
        }
      } finally {
        submissionInFlight.current = false;
      }
    },
    [token, view?.assetCode, startBackgroundPoll],
  );

  if (loadError) {
    return (
      <div
        role="alert"
        className="flex min-h-[80px] items-center rounded-lg border border-red-200 bg-red-50 px-4 py-4"
      >
        <p className="text-sm font-medium text-red-800">
          We could not load this claim right now. Please refresh the page.
        </p>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="flex min-h-[80px] items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-4">
        <span
          className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-slate-400 border-t-transparent"
          aria-hidden="true"
        />
        <p className="text-sm text-slate-600">Loading claim details...</p>
      </div>
    );
  }

  return (
    <ClaimStatusCard
      claimId={token}
      status={view.status}
      amountStroops={view.amountStroops}
      assetCode={view.assetCode}
      expiresAt={view.expiresAt}
      sweepNote={view.sweepNote}
      supportEmail={supportEmail}
      onClaim={handleClaim}
      claimedByMe={view.claimedByMe}
      sweepDestination={view.sweepDestination}
      sweepTxHash={view.sweepTxHash}
      sweepAmountStroops={view.sweepAmountStroops}
    />
  );
}
