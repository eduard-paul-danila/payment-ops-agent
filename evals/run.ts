// Runs the agent with the real model against a fixed snapshot of the payment
// system and checks behaviour, not exact wording. `npm run eval`
// Needs OPENAI_API_KEY; OPENAI_MODEL picks the model.
import { OpenAiLlm } from '../src/agent/openai-llm.ts';
import { CASES } from './cases.ts';
import { type Outcome, runCase } from './harness.ts';

if (!process.env.OPENAI_API_KEY) {
  console.error('Set OPENAI_API_KEY to run the evals (they call the real model).');
  process.exit(1);
}

const llm = new OpenAiLlm();
const only = process.argv[2];
const outcomes: Outcome[] = [];
for (const test of CASES.filter((c) => !only || c.name.includes(only))) {
  const outcome = await runCase(test, llm);
  outcomes.push(outcome);
  console.log(`${outcome.passed ? '✓' : '✗'} ${outcome.name}${outcome.failures.length ? `\n    ${outcome.failures.join('\n    ')}` : ''}`);
}

const passed = outcomes.filter((o) => o.passed).length;
const tokens = outcomes.reduce((sum, o) => sum + o.tokens, 0);
console.log(`\n${passed}/${outcomes.length} passed · ${tokens} tokens · model ${process.env.OPENAI_MODEL ?? 'gpt-4.1-mini'}`);
process.exitCode = passed === outcomes.length ? 0 : 1;
