import { NextRequest } from 'next/server';
import { rejectCrossOrigin } from '@/lib/same-origin';
import { forwardAccountsRequest, getRequestId } from '../../_proxy';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const rejected = rejectCrossOrigin(req);
  if (rejected) return rejected;

  const { id } = await params;
  const requestId = getRequestId(req);

  return forwardAccountsRequest(
    req,
    `/accounts/${encodeURIComponent(id)}/claim-link`,
    { method: 'POST' },
    requestId,
  );
}
