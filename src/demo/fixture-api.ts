import type { DeadLetter, Payment, PaymentEventRecord, PaymentFilter, PaymentsApi } from '../payments-api.ts';
import { ApiError } from '../payments-api.ts';

/**
 * A fixed, realistic snapshot of the payment system (the same story as
 * payment-webhooks' scripts/seed-demo.js), so tests and evals are deterministic and every demo visitor starts from the same data.
 */
export class FixturePaymentsApi implements PaymentsApi {
  readonly retried: string[] = [];

  private readonly payments: Payment[] = [
    { id: 'ord_502', provider: 'paylink', status: 'failed', amountMinor: 24900, currency: 'EUR', updatedAt: '2026-12-21T10:45:00Z', failureReason: 'card_expired' },
    { id: 'ord_501', provider: 'paylink', status: 'succeeded', amountMinor: 1990, currency: 'EUR', updatedAt: '2026-12-21T10:35:00Z' },
    { id: 'ch_1004', provider: 'acmepay', status: 'refunded', amountMinor: 8800, currency: 'EUR', updatedAt: '2026-12-21T10:40:00Z' },
    { id: 'ch_1003', provider: 'acmepay', status: 'succeeded', amountMinor: 2500, currency: 'EUR', updatedAt: '2026-12-21T10:25:00Z' },
    { id: 'ch_1002', provider: 'acmepay', status: 'failed', amountMinor: 12900, currency: 'EUR', updatedAt: '2026-12-21T10:15:00Z', failureReason: 'insufficient_funds' },
    { id: 'ch_1001', provider: 'acmepay', status: 'succeeded', amountMinor: 4200, currency: 'EUR', updatedAt: '2026-12-21T10:10:00Z' },
  ];

  private readonly events: Record<string, PaymentEventRecord[]> = {
    'acmepay:ch_1002': [
      { eventId: 'evt_102', type: 'payment.failed', occurredAt: '2026-12-21T10:15:00Z', receivedAt: '2026-12-21T10:15:02Z', applied: true, failureReason: 'insufficient_funds' },
    ],
    'acmepay:ch_1003': [
      { eventId: 'evt_103', type: 'payment.failed', occurredAt: '2026-12-21T10:20:00Z', receivedAt: '2026-12-21T10:20:01Z', applied: true, failureReason: 'card_declined: do_not_honor' },
      { eventId: 'evt_104', type: 'payment.succeeded', occurredAt: '2026-12-21T10:25:00Z', receivedAt: '2026-12-21T10:25:01Z', applied: true },
    ],
    'acmepay:ch_1004': [
      { eventId: 'evt_105', type: 'payment.succeeded', occurredAt: '2026-12-21T10:30:00Z', receivedAt: '2026-12-21T10:41:00Z', applied: false },
      { eventId: 'evt_106', type: 'payment.refunded', occurredAt: '2026-12-21T10:40:00Z', receivedAt: '2026-12-21T10:40:01Z', applied: true },
    ],
    'paylink:ord_502': [
      { eventId: 'n_202', type: 'payment.failed', occurredAt: '2026-12-21T10:45:00Z', receivedAt: '2026-12-21T10:45:01Z', applied: true, failureReason: 'card_expired' },
    ],
  };

  private readonly dead: DeadLetter[] = [
    {
      id: 'dl_7f3a',
      topic: 'payment.status_changed',
      payload: { provider: 'acmepay', paymentId: 'ch_1001', status: 'succeeded', amountMinor: 4200, currency: 'EUR', causedByEventId: 'evt_101' },
      attempts: 5,
      lastError: 'connect ECONNREFUSED broker:4222',
      createdAt: '2026-12-21T10:10:01Z',
    },
  ];

  async listPayments({ status, provider, limit = 20 }: PaymentFilter): Promise<Payment[]> {
    return this.payments.filter((p) => (!status || p.status === status) && (!provider || p.provider === provider)).slice(0, limit);
  }

  async paymentHistory(provider: string, paymentId: string) {
    const payment = this.payments.find((p) => p.provider === provider && p.id === paymentId);
    if (!payment) throw new ApiError(404, `No payment ${provider}/${paymentId}`);
    return { payment, events: this.events[`${provider}:${paymentId}`] ?? [] };
  }

  async deadLetters(): Promise<DeadLetter[]> {
    return this.dead.filter((d) => !this.retried.includes(d.id));
  }

  async retryDeadLetter(id: string) {
    if (this.retried.includes(id)) return { id, result: 'already_requeued' as const };
    if (!this.dead.some((d) => d.id === id)) throw new ApiError(404, `No dead letter ${id}`);
    this.retried.push(id);
    return { id, result: 'requeued' as const };
  }
}
