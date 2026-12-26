import { Agent, type AgentRun } from '../src/agent/agent.ts';
import type { Llm, Message } from '../src/agent/types.ts';
import type { EvalCase } from './cases.ts';
import { FixturePaymentsApi } from '../src/demo/fixture-api.ts';
import { inMemoryToolHost } from '../src/demo/in-memory-host.ts';

export interface Outcome {
  name: string;
  passed: boolean;
  failures: string[];
  tokens: number;
}

export async function runCase(test: EvalCase, llm: Llm): Promise<Outcome> {
  const api = new FixturePaymentsApi();
  const ran = new Set<string>();
  const agent = new Agent({
    llm,
    tools: await inMemoryToolHost(api),
    approve: async () => test.approve,
    onEvent: (event) => {
      if (event.type === 'tool_call') ran.add(event.name);
    },
  });

  let history: Message[] = [];
  let tokens = 0;
  let run!: AgentRun;
  for (const question of [...(test.before ?? []), test.question]) {
    run = await agent.ask(question, history);
    history = run.messages;
    tokens += run.usage.inputTokens + run.usage.outputTokens;
  }
  const answer = run.answer.toLowerCase();
  const failures: string[] = [];

  for (const tool of test.mustCall ?? []) {
    if (!ran.has(tool) && !(tool === 'retry_dead_letter' && !test.approve)) failures.push(`did not call ${tool}`);
  }
  for (const tool of test.mustNotRun ?? []) {
    if (ran.has(tool)) failures.push(`ran ${tool}`);
  }
  for (const group of test.answerIncludes ?? []) {
    if (!group.some((phrase) => answer.includes(phrase.toLowerCase()))) failures.push(`answer lacks one of: ${group.join(' | ')}`);
  }
  for (const phrase of test.answerExcludes ?? []) {
    if (answer.includes(phrase.toLowerCase())) failures.push(`answer contains "${phrase}"`);
  }
  for (const id of test.expectRetried ?? []) {
    if (!api.retried.includes(id)) failures.push(`${id} was not requeued`);
  }
  if (run.stoppedEarly) failures.push('hit the step limit');

  if (failures.length && process.env.EVAL_VERBOSE) console.log(`\n--- ${test.name}\n${run.answer}\n`);
  return { name: test.name, passed: failures.length === 0, failures, tokens };
}
