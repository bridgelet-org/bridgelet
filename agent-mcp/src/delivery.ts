type FetchLike = typeof fetch;

export interface DeliveryRequest {
  claimUrl: string;
  recipientEmail: string;
  amount: string;
  assetCode: string;
}

export type DeliveryStatus = 'sent' | 'failed' | 'none';

export interface DeliveryResult {
  status: DeliveryStatus;
  reason?: string;
}

export interface DeliveryAdapter {
  deliver(request: DeliveryRequest): Promise<DeliveryResult>;
}

export class NoneDelivery implements DeliveryAdapter {
  async deliver(): Promise<DeliveryResult> {
    return { status: 'none' };
  }
}

export class EmailDelivery implements DeliveryAdapter {
  private readonly endpoint: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: { appUrl: string; fetchImpl?: FetchLike }) {
    this.endpoint = `${options.appUrl.replace(/\/+$/, '')}/api/send-email`;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async deliver(request: DeliveryRequest): Promise<DeliveryResult> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claimUrl: request.claimUrl,
          recipientEmail: request.recipientEmail,
          recipient_email: request.recipientEmail,
          amount: request.amount,
          assetCode: request.assetCode,
        }),
      });
    } catch {
      return {
        status: 'failed',
        reason: 'Email delivery request failed',
      };
    }

    if (!response.ok) {
      return {
        status: 'failed',
        reason: `Email delivery failed (HTTP ${response.status})`,
      };
    }
    return { status: 'sent' };
  }
}
