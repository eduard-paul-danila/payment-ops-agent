import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ApiError, type PaymentsApi } from '../payments-api.ts';

const provider = z.enum(['acmepay', 'paylink']).describe('Payment provider');

function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

/** Errors go back to the model as tool results (isError), so it can explain or try something else. */
async function run(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await work());
  } catch (err) {
    const message = err instanceof ApiError ? `${err.status}: ${err.message}` : (err as Error).message;
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

/**
 * The agent's whole view of the payment system. Read-only tools say so with
 * `readOnlyHint`; the agent asks a human before calling anything that does not.
 */
export function registerPaymentTools(server: McpServer, api: PaymentsApi): void {
  server.registerTool(
    'list_payments',
    {
      title: 'List payments',
      description:
        'Latest payments, newest first. Filter by status (e.g. "failed") and/or provider. ' +
        'Amounts are in minor units (cents). Failed payments include the decline reason.',
      inputSchema: {
        status: z.enum(['pending', 'failed', 'succeeded', 'refunded']).optional(),
        provider: provider.optional(),
        limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => run(() => api.listPayments(args)),
  );

  server.registerTool(
    'get_payment_history',
    {
      title: 'Payment history',
      description:
        'One payment and every webhook event received for it, oldest first. ' +
        '`applied: false` means the event arrived out of order and did not change the status.',
      inputSchema: { provider, paymentId: z.string().min(1) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ provider, paymentId }) => run(() => api.paymentHistory(provider, paymentId)),
  );

  server.registerTool(
    'list_dead_letters',
    {
      title: 'List dead letters',
      description:
        'Outbox messages that could not be published to the message broker after all retries, with the last error. ' +
        'Each one is a payment status change that downstream systems have not received.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => run(() => api.deadLetters()),
  );

  server.registerTool(
    'retry_dead_letter',
    {
      title: 'Retry a dead letter',
      description:
        'Moves one dead-lettered message back to the outbox so it is published again. ' +
        'Changes state. Idempotent: retrying the same message twice returns "already_requeued".',
      inputSchema: { messageId: z.string().min(1).describe('The dead letter id from list_dead_letters') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ messageId }) => run(() => api.retryDeadLetter(messageId)),
  );
}
