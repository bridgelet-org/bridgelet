/**
 * Issue #767: tiny local stub SDK used by the frontend e2e suite.
 *
 * Serves the exact HTTP surface the Next.js app depends on, with fixed
 * responses so the suite is deterministic and needs no testnet, no bridgelet-sdk
 * instance, and no real Varial:
 *
 *   SDK (proxied from the Next server via BRIDGELET_SDK_URL)
 *     POST /accounts        → account-creation response (with a claim URL)
 *     GET  /accounts        → account list (limit/offset)
 *     GET  /accounts/:id    → account status
 *     POST /claims/verify   → 200 / 400 / 401 / 404 / 409 (token-driven)
 *     POST /claims/redeem   → 200 success or 500 SWEEP_CONTRACT_FAILED
 *     POST /claims/smart-account/relay → 201 sponsorship (func/auth validated)
 *
 *   Horizon (browser → NEXT_PUBLIC_HORIZON_URL)
 *     GET  /accounts/:id    → loadAccount (native balance + sequence)
 *     POST /transactions    → 200 { hash } (no result_xdr → SDK returns as-is)
 *
 * Claim behaviour is driven by the token so each spec can force a case:
 *   contains "claimed"  → verify 409 (already redeemed)
 *   contains "expired"  → verify 401 (past expiry)
 *   contains "invalid"  → verify 404 (no such claim)
 *   contains "fail"     → verify 200 but redeem 500 SWEEP_CONTRACT_FAILED
 *   anything else       → verify 200 and redeem success
 */

import { createServer } from 'node:http';

const PORT = Number(process.env['STUB_SDK_PORT'] || 4100);
const APP_URL = process.env['NEXT_PUBLIC_APP_URL'] || 'http://localhost:3000';

// A real, valid Stellar strkey is required: Operation.payment() validates the
// destination before building the transaction XDR.
const EPHEMERAL_PUBLIC_KEY = 'GCQZD2HXO42UGHOSUFQZG27FBOAYV35QZ5SIVE5AEJ5M5N57FAPESIYI';
const DEFAULT_OWNER = 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI';
const OTHER_OWNER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/** In-memory store so POST /accounts followed by GET /accounts/:id is coherent. */
const accounts = new Map();
const accountOwners = new Map();
const sdkRequests = [];

function saveAccount(account, owner) {
  accounts.set(account.accountId, account);
  accountOwners.set(account.accountId, owner);
}

function ownedAccount(owner, id) {
  const account = accounts.get(id);
  if (!account || accountOwners.get(id) !== owner) return null;
  return account;
}

function recordSdkRequest(req, path) {
  sdkRequests.push({
    method: req.method || 'GET',
    path,
    authorization: req.headers.authorization || null,
  });
  if (sdkRequests.length > 200) sdkRequests.shift();
}

function iso(daysFromNow = 0) {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

function base64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function makeSenderToken(address) {
  const now = Math.floor(Date.now() / 1000);
  return [
    base64url({ alg: 'HS256', typ: 'JWT' }),
    base64url({ sub: address, role: 'sender', type: 'api', iat: now, exp: now + 3600 }),
    'stub-signature',
  ].join('.');
}

function readSenderToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length);
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (
      typeof payload.sub !== 'string' ||
      payload.role !== 'sender' ||
      payload.type !== 'api' ||
      typeof payload.exp !== 'number' ||
      payload.exp * 1000 <= Date.now()
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function requireSender(req, res) {
  const sender = readSenderToken(req);
  if (!sender) {
    json(res, 401, errorBody('UNAUTHORIZED', 'A valid sender token is required.'));
  }
  return sender;
}

function makeAccount(id, amount, asset, owner) {
  const account = {
    accountId: id,
    publicKey: EPHEMERAL_PUBLIC_KEY,
    claimUrl: `${APP_URL}/claim/${id}`,
    amount,
    asset,
    status: 'pending_claim',
    expiresAt: iso(7),
    createdAt: iso(0),
  };
  saveAccount(account, owner);
  return account;
}

// Pre-seed accounts for two different senders so history isolation can be
// asserted. The first sender also has a claimed payment where no new link
// should be offered.
['stub-claim-1', 'stub-claim-2'].forEach((id, i) => {
  makeAccount(id, `${10 + i}.0000000`, 'XLM', DEFAULT_OWNER);
});
makeAccount('stub-claimed-1', '25.0000000', 'XLM', DEFAULT_OWNER).status = 'claimed';
makeAccount('stub-other-1', '77.0000000', 'XLM', OTHER_OWNER);

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(payload);
}

function errorBody(code, message) {
  return { error: { code, message, statusCode: 400 } };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // Horizon posts form-encoded `tx=...`; ignore it.
    return {};
  }
}

function handleClaimVerify(token) {
  if (token.includes('claimed')) {
    return { status: 409, body: errorBody('ALREADY_CLAIMED', 'This claim link was already used.') };
  }
  if (token.includes('expired')) {
    return { status: 401, body: errorBody('TOKEN_EXPIRED', 'This claim link has expired.') };
  }
  if (token.includes('invalid')) {
    return { status: 404, body: errorBody('TOKEN_NOT_FOUND', 'No claim matches this link.') };
  }
  return {
    status: 200,
    body: {
      valid: true,
      accountId: token,
      amount: '100.0000000',
      asset: 'native',
      expiresAt: iso(1),
    },
  };
}

function handleClaimRedeem(token) {
  if (token.includes('fail')) {
    return {
      status: 500,
      body: errorBody('SWEEP_CONTRACT_FAILED', 'The on-chain sweep failed.'),
    };
  }
  return {
    status: 200,
    body: {
      success: true,
      txHash: 'stub-tx-hash-0000',
      amountSwept: '100.0000000',
      asset: 'native',
      destination: EPHEMERAL_PUBLIC_KEY,
      sweptAt: iso(0),
      message: 'Payment claimed.',
    },
  };
}

function horizonAccount(publicKey) {
  return {
    account_id: publicKey,
    sequence: '123456789',
    subentry_count: 0,
    home_domain: '',
    last_modified_ledger: 1,
    last_modified_time: new Date().toISOString(),
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false },
    balances: [
      {
        balance: '10000.0000000',
        asset_type: 'native',
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
      },
    ],
    signers: [{ weight: 1, key: publicKey, type: 'ed25519_public_key' }],
    data: {},
    // stellar-sdk's checkMemoRequired reads `data_attr['config.memo_required']`,
    // so an account with no data attributes must still expose an empty map.
    data_attr: {},
    num_sponsoring: 0,
    num_sponsored: 0,
    paging_token: '1',
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  // ── Horizon (browser submits the sender's payment here) ────────────────
  if (path.startsWith('/horizon/accounts/')) {
    const publicKey = decodeURIComponent(path.slice('/horizon/accounts/'.length));
    json(res, 200, horizonAccount(publicKey || EPHEMERAL_PUBLIC_KEY));
    return;
  }
  if (path === '/horizon/transactions') {
    await readBody(req);
    json(res, 200, { hash: 'stub-tx-hash-0000', ledger: 1, successful: true, paging_token: '1' });
    return;
  }

  // ── Claims (called directly by the browser) ────────────────────────────
  if (path === '/claims/verify' && method === 'POST') {
    const body = await readBody(req);
    const result = handleClaimVerify(String(body.claimToken || ''));
    json(res, result.status, result.body);
    return;
  }
  if (path === '/claims/smart-account/relay' && method === 'POST') {
    const body = await readBody(req);
    const claimToken = String(body.claimToken || '');
    if (claimToken.includes('relay-rate')) {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': '30',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(errorBody('RATE_LIMITED', 'Too many relay attempts.')));
      return;
    }
    if (claimToken.includes('relay-refused')) {
      json(res, 400, errorBody('SPONSORSHIP_REFUSED', 'Sponsorship was refused.'));
      return;
    }
    if (
      typeof body.func !== 'string' ||
      body.func.length === 0 ||
      !Array.isArray(body.auth) ||
      body.auth.length === 0
    ) {
      json(res, 400, errorBody('INVALID_DEPLOYMENT', 'func and auth are required.'));
      return;
    }
    json(res, 201, {
      success: true,
      transactionId: 'stub-relay-transaction',
      txHash: 'ab'.repeat(32),
      status: 'submitted',
      message: 'Smart account deployment submitted.',
    });
    return;
  }
  if (path === '/claims/redeem' && method === 'POST') {
    const body = await readBody(req);
    const destination = String(body.destinationAddress || '');
    if (destination && !/^[GC][A-Z2-7]{55}$/.test(destination)) {
      json(res, 400, errorBody('INVALID_DESTINATION', 'Destination address is invalid.'));
      return;
    }
    const result = handleClaimRedeem(String(body.claimToken || ''));
    json(res, result.status, result.body);
    return;
  }

  if (path === '/auth/challenge' && method === 'POST') {
    const body = await readBody(req);
    json(res, 201, {
      challenge: `stub-challenge-${String(body.address || '')}-${Date.now()}`,
      expiresAt: iso(0.01),
    });
    return;
  }
  if (path === '/auth/verify' && method === 'POST') {
    const body = await readBody(req);
    if (typeof body.address !== 'string' || typeof body.signedChallenge !== 'string') {
      json(res, 400, errorBody('INVALID_REQUEST', 'Address and signed challenge are required.'));
      return;
    }
    json(res, 201, {
      token: makeSenderToken(body.address),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    return;
  }

  if (path === '/__stub/requests' && method === 'GET') {
    json(res, 200, { requests: sdkRequests });
    return;
  }
  if (path === '/__stub/requests' && method === 'DELETE') {
    sdkRequests.length = 0;
    res.writeHead(204);
    res.end();
    return;
  }

  // ── Accounts (proxied from the Next server) ────────────────────────────
  if (path.startsWith('/accounts')) {
    recordSdkRequest(req, path);
  }
  if (path === '/accounts' && method === 'POST') {
    const sender = requireSender(req, res);
    if (!sender) return;
    const body = await readBody(req);
    if (
      typeof body.fundingSource === 'string' &&
      body.fundingSource.length > 0 &&
      body.fundingSource !== sender.sub
    ) {
      json(res, 403, errorBody('FORBIDDEN', 'Funding source must match the signed-in sender.'));
      return;
    }
    const id = `stub-claim-${accounts.size + 1}`;
    const account = makeAccount(id, body.amount || '1.0000000', 'XLM', sender.sub);
    account.status = 'pending_payment';
    json(res, 201, account);
    return;
  }
  if (path === '/accounts' && method === 'GET') {
    const sender = requireSender(req, res);
    if (!sender) return;
    const all = [...accounts.values()].filter(
      (account) => accountOwners.get(account.accountId) === sender.sub,
    );
    const limit = Number(url.searchParams.get('limit') || all.length);
    const offset = Number(url.searchParams.get('offset') || 0);
    // The real SDK returns `{ accounts, total }`, not a bare array (#956).
    json(res, 200, { accounts: all.slice(offset, offset + limit), total: all.length });
    return;
  }
  const claimLinkMatch = /^\/accounts\/([^/]+)\/claim-link$/.exec(path);
  if (claimLinkMatch && method === 'POST') {
    const sender = requireSender(req, res);
    if (!sender) return;
    const id = decodeURIComponent(claimLinkMatch[1]);
    if (!ownedAccount(sender.sub, id)) {
      json(res, 404, errorBody('NOT_FOUND', 'Payment not found.'));
      return;
    }
    json(res, 201, { claimUrl: `${APP_URL}/claim/rotated-${id}` });
    return;
  }
  const eventsMatch = /^\/accounts\/([^/]+)\/events$/.exec(path);
  if (eventsMatch && method === 'GET') {
    const sender = requireSender(req, res);
    if (!sender) return;
    const id = decodeURIComponent(eventsMatch[1]);
    if (!ownedAccount(sender.sub, id)) {
      json(res, 404, errorBody('NOT_FOUND', 'Payment not found.'));
      return;
    }
    json(res, 200, []);
    return;
  }
  const accountMatch = /^\/accounts\/([^/]+)$/.exec(path);
  if (accountMatch && method === 'GET') {
    const sender = requireSender(req, res);
    if (!sender) return;
    const id = decodeURIComponent(accountMatch[1]);
    const account = ownedAccount(sender.sub, id);
    if (!account) {
      json(res, 404, errorBody('NOT_FOUND', 'Payment not found.'));
      return;
    }
    json(res, 200, account);
    return;
  }

  json(res, 404, errorBody('NOT_FOUND', `stub-sdk has no route for ${method} ${path}`));
});

server.listen(PORT, () => {
  console.log(`[stub-sdk] listening on http://localhost:${PORT}`);
});
