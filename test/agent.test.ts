import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Agent } from '../src/agent/agent.ts';
import type { AgentEvent, Message } from '../src/agent/types.ts';
import { FixturePaymentsApi } from '../src/demo/fixture-api.ts';
import { inMemoryToolHost } from '../src/demo/in-memory-host.ts';
import { call, ScriptedLlm } from './fake-llm.ts';

async function setup(replies: ConstructorParameters<typeof ScriptedLlm>[0], approve = async () => true) {
  const api = new FixturePaymentsApi();
  const llm = new ScriptedLlm(replies);
  const events: AgentEvent[] = [];
  const approvals: string[] = [];
  const agent = new Agent({
    llm,
    tools: await inMemoryToolHost(api),
    approve: async (c) => {
      approvals.push(c.name);
      return approve();
    },
    onEvent: (e) => events.push(e),
    maxSteps: 4,
  });
  return { api, llm, agent, events, approvals };
}

const toolMessages = (messages: Message[]) =>
  messages.filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool').map((m) => m.content);

describe('Agent', () => {
  it('answers directly when no tool is needed', async () => {
    const { agent } = await setup([{ content: 'Hi!' }]);
    const run = await agent.ask('hello');
    assert.equal(run.answer, 'Hi!');
    assert.equal(run.steps, 1);
  });

  it('runs read-only tools without asking and feeds the results back to the model', async () => {
    const { agent, llm, approvals } = await setup([
      { toolCalls: [call('get_payment_history', { provider: 'acmepay', paymentId: 'ch_1002' })] },
      { content: 'ch_1002 failed: insufficient_funds.' },
    ]);

    const run = await agent.ask('Why did ch_1002 fail?');

    assert.equal(run.answer, 'ch_1002 failed: insufficient_funds.');
    assert.deepEqual(approvals, []);
    assert.match(toolMessages(llm.calls[1])[0], /insufficient_funds/);
  });

  it('asks before a state-changing tool and runs it once approved', async () => {
    const { agent, api, approvals } = await setup([
      { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' })] },
      { content: 'Requeued.' },
    ]);

    await agent.ask('Retry the dead letter');

    assert.deepEqual(approvals, ['retry_dead_letter']);
    assert.deepEqual(api.retried, ['dl_7f3a']);
  });

  it('never runs a state-changing tool the operator rejected', async () => {
    const { agent, api, llm } = await setup(
      [{ toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' })] }, { content: 'I did not retry it.' }],
      async () => false,
    );

    await agent.ask('Retry the dead letter');

    assert.deepEqual(api.retried, []);
    assert.match(toolMessages(llm.calls[1])[0], /rejected/);
  });

  it('does not repeat the same state-changing call in one conversation', async () => {
    const { agent, api, approvals } = await setup([
      { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' }, 'a')] },
      { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' }, 'b')] },
      { content: 'Done.' },
    ]);

    await agent.ask('Retry it, and make sure');

    assert.deepEqual(api.retried, ['dl_7f3a']);
    assert.deepEqual(approvals, ['retry_dead_letter']);
  });

  it('lets a state-changing call that failed be tried again', async () => {
    const { agent, api, approvals } = await setup([
      { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' }, 'a')] },
      { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' }, 'b')] },
      { content: 'Done.' },
    ]);
    const retry = api.retryDeadLetter.bind(api);
    let failures = 1;
    api.retryDeadLetter = async (id) => {
      if (failures-- > 0) throw new Error('broker is down');
      return retry(id);
    };

    await agent.ask('Retry it');

    assert.deepEqual(api.retried, ['dl_7f3a']);
    assert.equal(approvals.length, 2);
  });

  it('turns unknown tools and invalid JSON arguments into errors the model can see', async () => {
    const { agent, llm } = await setup([
      { toolCalls: [call('delete_everything', {}), call('list_payments', '{not json')] },
      { content: 'Sorry.' },
    ]);

    await agent.ask('?');

    const [unknown, invalid] = toolMessages(llm.calls[1]);
    assert.match(unknown, /Unknown tool "delete_everything"/);
    assert.match(invalid, /must be a JSON object/);
  });

  it('stops after maxSteps when the model keeps calling tools', async () => {
    const loop = { toolCalls: [call('list_dead_letters', {})] };
    const { agent } = await setup([loop, loop, loop, loop, loop]);

    const run = await agent.ask('loop forever');

    assert.equal(run.stoppedEarly, true);
    assert.equal(run.steps, 4);
  });

  it('keeps the conversation for follow-up questions', async () => {
    const { agent, llm } = await setup([{ content: 'First.' }, { content: 'Second.' }]);

    const first = await agent.ask('one');
    await agent.ask('two', first.messages);

    assert.deepEqual(
      llm.calls[1].map((m) => m.role),
      ['system', 'user', 'assistant', 'user'],
    );
  });
});
