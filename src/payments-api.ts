// Typed client for the ops API of payment-webhooks
// (https://github.com/eduard-paul-danila/payment-webhooks#ops-api).

export type PaymentStatus = 'pending' | 'failed' | 'succeeded' | 'refunded';

export interface Payment {
  id: string;
  provider: string;
  status: PaymentStatus;
  amountMinor: number;
  currency: string;
  updatedAt: string;
  failureReason?: string;
}

export interface PaymentEventRecord {
  eventId: string;
  type: string;
  occurredAt: string;
  receivedAt: string;
  applied: boolean;
  failureReason?: string;
}

export interface DeadLetter {
  id: string;
  topic: string;
  payload: Record<string, unknown>;
  attempts: number;
  lastError?: string;
  createdAt: string;
}

export interface PaymentFilter {
  status?: PaymentStatus;
  provider?: string;
  limit?: number;
}

/** What the MCP tools need. The HTTP client implements it; tests and evals use in-memory fixtures. */
export interface PaymentsApi {
  listPayments(filter: PaymentFilter): Promise<Payment[]>;
  paymentHistory(provider: string, paymentId: string): Promise<{ payment: Payment; events: PaymentEventRecord[] }>;
  deadLetters(): Promise<DeadLetter[]>;
  retryDeadLetter(id: string): Promise<{ id: string; result: 'requeued' | 'already_requeued' }>;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class HttpPaymentsApi implements PaymentsApi {
  private readonly baseUrl: string;
  private readonly opsKey: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, opsKey: string, timeoutMs = 5000) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.opsKey = opsKey;
    this.timeoutMs = timeoutMs;
  }

  listPayments(filter: PaymentFilter): Promise<Payment[]> {
    const query = new URLSearchParams();
    if (filter.status) query.set('status', filter.status);
    if (filter.provider) query.set('provider', filter.provider);
    if (filter.limit) query.set('limit', String(filter.limit));
    return this.request('GET', `/ops/payments?${query}`);
  }

  paymentHistory(provider: string, paymentId: string) {
    return this.request<{ payment: Payment; events: PaymentEventRecord[] }>(
      'GET',
      `/ops/payments/${encodeURIComponent(provider)}/${encodeURIComponent(paymentId)}/events`,
    );
  }

  deadLetters(): Promise<DeadLetter[]> {
    return this.request('GET', '/ops/dead-letters');
  }

  retryDeadLetter(id: string) {
    return this.request<{ id: string; result: 'requeued' | 'already_requeued' }>(
      'POST',
      `/ops/dead-letters/${encodeURIComponent(id)}/retry`,
    );
  }

  private async request<T>(method: string, path: string): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { 'x-ops-key': this.opsKey },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new ApiError(response.status, body?.message ?? `HTTP ${response.status}`);
    }
    return body as T;
  }
}
