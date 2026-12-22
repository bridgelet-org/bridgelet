'use client';

import { useState } from 'react';
import { connectFreighter } from '@/lib/wallet';
import { signInWithWallet, signOut } from '@/lib/auth-client';
import { ChainSelector } from '@/components/chain-selector';
import { analytics } from '@/lib/analytics';

type ConnectStepProps = {
  publicKey: string;
  onConnected: (publicKey: string) => void;
};

export function ConnectStep({ publicKey, onConnected }: ConnectStepProps) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'signing-in' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [connectedWallet, setConnectedWallet] = useState<{ publicKey: string } | null>(null);

  function showError(err: unknown) {
    setStatus('error');
    setError(err instanceof Error ? err.message : 'Failed to connect wallet.');
    // Sender's wallet refused connection (§6 `wallet_connection_failed`).
    analytics.errorDisplayed({
      journey: 'sender',
      errorType: 'wallet_connection_failed',
      errorCode: err instanceof Error ? 'CONNECTION_DENIED' : 'unknown',
      sourceScreen: 'send_form_connect',
    });
  }

  async function handleConnect() {
    setStatus('connecting');
    setError(null);
    try {
      const wallet = await connectFreighter();
      setConnectedWallet(wallet);
      setStatus('idle');
    } catch (err) {
      showError(err);
    }
  }

  async function handleSignIn() {
    if (!connectedWallet) return;
    setStatus('signing-in');
    setError(null);
    try {
      await signInWithWallet(connectedWallet.publicKey);
      setStatus('idle');
      onConnected(connectedWallet.publicKey);
    } catch (err) {
      await signOut().catch(() => undefined);
      showError(err);
    }
  }

  if (publicKey) {
    return (
      <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 dark:border-green-800 dark:bg-green-950">
        <p className="text-sm font-medium text-green-800 dark:text-green-300">Wallet connected</p>
        <p className="mt-0.5 break-all font-mono text-xs text-green-700 dark:text-green-400">
          {publicKey}
        </p>
      </div>
    );
  }

  if (connectedWallet) {
    return (
      <div className="space-y-3">
        <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 dark:border-green-800 dark:bg-green-950">
          <p className="text-sm font-medium text-green-800 dark:text-green-300">Wallet connected</p>
          <p className="mt-0.5 break-all font-mono text-xs text-green-700 dark:text-green-400">
            {connectedWallet.publicKey}
          </p>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Sign in with your wallet to verify ownership before creating a payment.
        </p>
        <button
          type="button"
          onClick={handleSignIn}
          disabled={status === 'signing-in'}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-60 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          {status === 'signing-in' ? 'Signing in…' : 'Sign in with Freighter'}
        </button>
        {status === 'error' && error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Connect your wallet, then sign in to authorise payments. No password required: signing with
        your key proves you control the address.
      </p>

      <div className="py-2">
        <ChainSelector />
      </div>
      <button
        type="button"
        onClick={handleConnect}
        disabled={status === 'connecting'}
        className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-60 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
      >
        {status === 'connecting' ? 'Connecting…' : 'Connect Freighter Wallet'}
      </button>
      {status === 'error' && error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <p className="text-xs text-slate-500 dark:text-slate-400">
        <a
          href="https://docs.freighter.app"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 hover:text-slate-800 dark:hover:text-slate-200"
        >
          Install Freighter
        </a>
      </p>
    </div>
  );
}
