const UPSTREAM_TIMEOUT_MS = 15_000;

export class AuthUpstreamConfigError extends Error {}

export interface AuthUpstreamResponse {
  status: number;
  text: string;
}

export async function callSdkAuth(
  path: string,
  body: unknown,
  requestId: string,
): Promise<AuthUpstreamResponse> {
  const sdkUrl = process.env.BRIDGELET_SDK_URL;
  if (!sdkUrl) {
    console.error('[bridgelet/auth] Missing required env var: BRIDGELET_SDK_URL');
    throw new AuthUpstreamConfigError();
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(`${sdkUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Request-Id': requestId,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { status: response.status, text: await response.text() };
  } finally {
    clearTimeout(timeout);
  }
}
