import Link from 'next/link';
import { cookies } from 'next/headers';
import { PageShell } from '@/components/page-shell';
import { SendHistory } from '@/components/send-history';
import { SESSION_COOKIE, readSessionToken } from '@/lib/session';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Sent payments',
  description: 'Payments created through this app and their claim status.',
};

function SignedOutPrompt() {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center dark:border-slate-700 dark:bg-slate-900">
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
        Sign in with your wallet to see your sent payments.
      </p>
      <Link
        href="/send"
        className="mt-3 inline-block rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-green-700"
      >
        Connect wallet
      </Link>
    </div>
  );
}

export default async function SendHistoryPage() {
  const cookieStore = await cookies();
  const session = readSessionToken(cookieStore.get(SESSION_COOKIE)?.value);

  return (
    <PageShell
      title="Sent payments"
      description="Payments created by your signed-in wallet, newest first. Claim links can be minted on demand."
    >
      {session ? <SendHistory /> : <SignedOutPrompt />}
    </PageShell>
  );
}
