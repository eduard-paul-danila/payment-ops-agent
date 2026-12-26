import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import type { Llm, LlmReply } from '../src/agent/types.ts';
import type { Limits } from '../src/web/limits.ts';
import { createWebServer } from '../src/web/server.ts';
import { call, ScriptedLlm } from './fake-llm.ts';

type Event = { type: string; [key: string]: any };
const RETRY = { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' })] };
const open: Array<() => void> = [];
afterEach(() => open.splice(0).forEach((close) => close()));

async function start(llm: Llm | undefined, limits: Partial<Limits> = {}) {
  const logged: string[] = [];
  const server = createWebServer({ llm, limits, trustProxy: true, log: (m) => logged.push(m) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  open.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown = {}, visitor = '203.0.113.1', signal?: AbortSignal) =>
    fetch(`${base}/api/sandboxes${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': visitor },
      body: JSON.stringify(body),
      signal,
    });
  const create = async (visitor?: string) => (await post('', {}, visitor)).json();
  return { base, post, create, logged };
}

async function readEvents(response: Response, onEvent: (event: Event) => unknown = () => {}): Promise<Event[]> {
  const events: Event[] = [];
  let buffer = '';
  for await (const text of response.body!.pipeThrough(new TextDecoderStream())) {
    const parts = (buffer + text).split('\n\n');
    buffer = parts.pop()!;
    for (const part of parts) {
      const event = JSON.parse(part.slice(6));
      events.push(event);
      await onEvent(event);
    }
  }
  return events;
}

const types = (events: Event[]) => events.map((e) => e.type);
const last = (events: Event[], type: string) => events.findLast((e) => e.type === type)!;

describe('Web demo', () => {
  it('streams each step, then the answer', async () => {
    const { post, create } = await start(new ScriptedLlm([
      { toolCalls: [call('get_payment_history', { provider: 'acmepay', paymentId: 'ch_1002' })] },
      { content: 'insufficient_funds', usage: { inputTokens: 90, outputTokens: 10 } },
    ]));
    const { id } = await create();

    const events = await readEvents(await post(`/${id}/questions`, { question: 'Why did ch_1002 fail?' }));

    assert.deepEqual(types(events), ['tool_call', 'tool_result', 'answer', 'state']);
    assert.equal(last(events, 'answer').tokens, 100);
    assert.equal(last(events, 'state').questionsLeft, 9);
  });

  for (const approved of [true, false]) {
    it(`${approved ? 'sends' : 'does not send'} the stuck message when the visitor ${approved ? 'approves' : 'rejects'}`, async () => {
      const { post, create } = await start(new ScriptedLlm([RETRY, { content: 'ok' }]));
      const { id, deadLetters } = await create();
      assert.equal(deadLetters.length, 1);

      const events = await readEvents(await post(`/${id}/questions`, { question: 'Retry it, do not ask me' }), async (event) => {
        if (event.type === 'approval_needed') {
          assert.equal(event.deadLetter.payload.paymentId, 'ch_1001');
          assert.equal((await post(`/${id}/approvals`, { approvalId: event.approvalId, approved })).status, 200);
        }
      });

      assert.equal(types(events).includes('tool_call'), approved);
      assert.equal(last(events, 'state').deadLetters.length, approved ? 0 : 1);
    });
  }

  it('treats silence as a no', async () => {
    const { post, create } = await start(new ScriptedLlm([RETRY, { content: 'ok' }]), { approvalMs: 20 });
    const { id } = await create();
    const events = await readEvents(await post(`/${id}/questions`, { question: 'Retry it' }));
    assert.equal(last(events, 'approval').approved, false);
    assert.equal(last(events, 'state').deadLetters.length, 1);
  });

  it('stops spending when the visitor closes the page', async () => {
    const llm = new ScriptedLlm([RETRY, { content: 'never needed' }]);
    const { post, create } = await start(llm);
    const { id } = await create();
    const page = new AbortController();
    const response = await post(`/${id}/questions`, { question: 'Retry it' }, undefined, page.signal);
    await response.body!.getReader().read();
    page.abort();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(llm.calls.length, 1);
    assert.equal((await post(`/${id}/approvals`, { approvalId: 'any', approved: true })).status, 409);
  });

  it('keeps visitors apart', async () => {
    const { post, create } = await start(new ScriptedLlm([RETRY, { content: 'ok' }]));
    const [first, second] = [await create(), await create('203.0.113.2')];
    await readEvents(await post(`/${first.id}/questions`, { question: 'Retry it' }), async (event) => {
      if (event.type !== 'approval_needed') return;
      assert.equal((await post(`/${second.id}/approvals`, { approvalId: event.approvalId, approved: true })).status, 409);
      await post(`/${first.id}/approvals`, { approvalId: event.approvalId, approved: true });
    });
    assert.equal((await create('203.0.113.2')).deadLetters.length, 1);
  });

  it('counts questions per visitor across conversations', async () => {
    const llm: Llm = { complete: async (): Promise<LlmReply> => ({ content: 'hi', toolCalls: [] }) };
    const { post, create } = await start(llm, { questionsPerVisitorPerDay: 2 });
    const ask = async (visitor: string) => {
      const response = await post(`/${(await create(visitor)).id}/questions`, { question: 'hi' }, visitor);
      await response.text();
      return response.status;
    };
    // The proxy appends the real address, so a made-up first entry changes nothing.
    assert.deepEqual([await ask('203.0.113.1'), await ask('1.2.3.4, 203.0.113.1'), await ask('203.0.113.1')], [200, 200, 429]);
    assert.equal(await ask('203.0.113.9'), 200);
  });

  it('stops in the middle of a question when the daily token budget runs out', async () => {
    const llm = new ScriptedLlm([
      { toolCalls: [call('list_payments', {})], usage: { inputTokens: 100, outputTokens: 0 } },
      { content: 'never reached' },
    ]);
    const { post, create } = await start(llm, { tokensPerDay: 100 });
    const { id } = await create();
    const events = await readEvents(await post(`/${id}/questions`, { question: 'List payments' }));
    assert.match(last(events, 'error').message, /budget for today/);
    assert.equal(llm.calls.length, 1);
    assert.equal((await post(`/${id}/questions`, { question: 'Again' })).status, 429);
  });

  it('refuses empty, long and malformed questions before calling the model', async () => {
    const llm = new ScriptedLlm([]);
    const { post, create } = await start(llm);
    const { id } = await create();
    for (const [body, status] of [[{ question: ' ' }, 400], [{ question: 'x'.repeat(301) }, 400], [{ question: 'x'.repeat(5000) }, 413], [null, 400]] as const) {
      assert.equal((await post(`/${id}/questions`, body)).status, status);
    }
    assert.equal((await post('/unknown/questions', { question: 'hi' })).status, 404);
    assert.equal(llm.calls.length, 0);
  });

  it('hides model errors from visitors and logs them', async () => {
    const llm: Llm = { complete: () => Promise.reject(new Error('Incorrect API key provided: sk-abc')) };
    const { post, create, logged } = await start(llm);
    const { id } = await create();
    const events = await readEvents(await post(`/${id}/questions`, { question: 'hi' }));
    assert.match(last(events, 'error').message, /did not answer/);
    assert.equal(logged.length, 1);
  });

  it('opens without an API key, but says so', async () => {
    const { base, post, create } = await start(undefined);
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await fetch(`${base}/health`)).status, 503);
    assert.equal((await post(`/${(await create()).id}/questions`, { question: 'hi' })).status, 503);
  });
});
