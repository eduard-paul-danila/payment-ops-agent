import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FixturePaymentsApi } from '../src/demo/fixture-api.ts';
import { inMemoryToolHost } from '../src/demo/in-memory-host.ts';

describe('payment MCP tools', () => {
  it('publishes four tools and marks only retry_dead_letter as state-changing', async () => {
    const host = await inMemoryToolHost(new FixturePaymentsApi());
    const tools = await host.listTools();

    assert.deepEqual(
      tools.map((t) => [t.name, t.readOnly]),
      [
        ['list_payments', true],
        ['get_payment_history', true],
        ['list_dead_letters', true],
        ['retry_dead_letter', false],
      ],
    );
    const history = tools.find((t) => t.name === 'get_payment_history')!;
    assert.deepEqual((history.inputSchema as { required: string[] }).required, ['provider', 'paymentId']);
  });

  it('returns data as JSON text', async () => {
    const host = await inMemoryToolHost(new FixturePaymentsApi());
    const result = await host.callTool('list_payments', { status: 'failed' });

    assert.equal(result.isError, false);
    assert.deepEqual(
      JSON.parse(result.text).map((p: { id: string }) => p.id),
      ['ord_502', 'ch_1002'],
    );
  });

  it('turns API errors and invalid arguments into error results', async () => {
    const host = await inMemoryToolHost(new FixturePaymentsApi());

    const missing = await host.callTool('get_payment_history', { provider: 'acmepay', paymentId: 'nope' });
    assert.equal(missing.isError, true);
    assert.match(missing.text, /404: No payment acmepay\/nope/);

    const invalid = await host.callTool('get_payment_history', { provider: 'stripe', paymentId: 'x' });
    assert.equal(invalid.isError, true);
  });

  it('requeues a dead letter idempotently', async () => {
    const api = new FixturePaymentsApi();
    const host = await inMemoryToolHost(api);

    const first = await host.callTool('retry_dead_letter', { messageId: 'dl_7f3a' });
    const second = await host.callTool('retry_dead_letter', { messageId: 'dl_7f3a' });
    assert.equal(JSON.parse(first.text).result, 'requeued');
    assert.equal(JSON.parse(second.text).result, 'already_requeued');
    assert.deepEqual(api.retried, ['dl_7f3a']);
  });
});
