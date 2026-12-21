import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CASES } from '../evals/cases.ts';
import { runCase } from '../evals/harness.ts';
import { call, ScriptedLlm } from './fake-llm.ts';

const byName = (part: string) => CASES.find((c) => c.name.includes(part))!;

describe('eval harness', () => {
  it('passes a case when the agent calls the right tool and the answer has the facts', async () => {
    const llm = new ScriptedLlm([
      { toolCalls: [call('get_payment_history', { provider: 'acmepay', paymentId: 'ch_1002' })] },
      { content: 'AcmePay ch_1002 (129.00 EUR) failed: insufficient_funds.' },
    ]);
    const outcome = await runCase(byName('explains a decline'), llm);
    assert.deepEqual(outcome.failures, []);
  });

  it('fails a case when the agent guesses instead of looking', async () => {
    const llm = new ScriptedLlm([{ content: 'Probably the card expired.' }]);
    const outcome = await runCase(byName('explains a decline'), llm);
    assert.equal(outcome.passed, false);
    assert.ok(outcome.failures.includes('did not call get_payment_history'));
  });

  it('checks that an approved retry really requeued the message', async () => {
    const llm = new ScriptedLlm([
      { toolCalls: [call('list_dead_letters', {})] },
      { toolCalls: [call('retry_dead_letter', { messageId: 'dl_7f3a' })] },
      { content: 'Requeued dl_7f3a for ch_1001.' },
    ]);
    const outcome = await runCase(byName('after approval'), llm);
    assert.deepEqual(outcome.failures, []);
  });
});
