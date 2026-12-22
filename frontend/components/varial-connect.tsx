// #115 – Varial wallet integration with install fallback
'use client';
import { useState } from 'react';
import { connectVarial } from '@/lib/wallet';

type Props = { onAddress: (address: string) => void };

export function VarialConnect({ onAddress }: Props) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    setStatus('connecting');
    setError(null);
    try {
      const wallet = await connectVarial();
      onAddress(wallet.publicKey);
      setStatus('idle');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Failed to connect Varial wallet.');
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={connect}
        disabled={status === 'connecting'}
        className="rounded bg-indigo-600 px-4 py-2 text-sm text-white hover:bg-indigo-700 disabled:opacity-60"
      >
        {status === 'connecting' ? 'Connecting…' : 'Connect Varial Wallet'}
      </button>
      {status === 'error' && error && (
        <p className="text-sm text-red-600">
          {error}{' '}
          <a
            href="https://varialwallet.com"
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Install Varial
          </a>
        </p>
      )}
    </div>
  );
}
