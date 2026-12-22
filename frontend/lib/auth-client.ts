import { signFreighterTransaction } from '@/lib/wallet';

export interface AuthSession {
  address: string;
  expiresAt: string;
}

interface ChallengeResponse {
  challenge: string;
  expiresAt: string;
}

interface SessionResponse {
  authenticated?: unknown;
  address?: unknown;
}

async function currentSessionAddress(): Promise<string | null> {
  try {
    const response = await fetch('/api/auth/session');
    if (!response.ok) return null;
    const body = (await response.json()) as SessionResponse;
    return body.authenticated === true && typeof body.address === 'string' ? body.address : null;
  } catch {
    return null;
  }
}

async function responseError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    message?: unknown;
  } | null;
  if (body && typeof body.error === 'object' && body.error !== null) {
    const nested = body.error as { message?: unknown };
    if (typeof nested.message === 'string' && nested.message) return nested.message;
  }
  if (body && typeof body.message === 'string' && body.message) return body.message;
  if (body && typeof body.error === 'string' && body.error) return body.error;
  return `Sign-in failed with status ${response.status}.`;
}

export async function signInWithWallet(address: string): Promise<AuthSession> {
  const existingAddress = await currentSessionAddress();
  if (existingAddress && existingAddress !== address) {
    await signOut();
  }

  const challengeResponse = await fetch('/api/auth/challenge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  if (!challengeResponse.ok) {
    throw new Error(await responseError(challengeResponse));
  }

  const challenge = (await challengeResponse.json()) as ChallengeResponse;
  if (!challenge.challenge) {
    throw new Error('The sign-in challenge was missing.');
  }

  const signed = await signFreighterTransaction(challenge.challenge);
  if (signed.signerAddress !== address) {
    throw new Error('The wallet changed while signing in. Reconnect and try again.');
  }

  const verifyResponse = await fetch('/api/auth/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, signedChallenge: signed.signedTxXdr }),
  });
  if (!verifyResponse.ok) {
    throw new Error(await responseError(verifyResponse));
  }

  return (await verifyResponse.json()) as AuthSession;
}

export async function signOut(): Promise<void> {
  await fetch('/api/auth/sign-out', { method: 'POST' });
}
