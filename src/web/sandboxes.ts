import { randomUUID } from 'node:crypto';
import { Agent } from '../agent/agent.ts';
import type { McpToolHost } from '../agent/mcp-tool-host.ts';
import type { AgentEvent, Llm, Message } from '../agent/types.ts';
import { FixturePaymentsApi } from '../demo/fixture-api.ts';
import { inMemoryToolHost } from '../demo/in-memory-host.ts';
import type { DeadLetter, Payment } from '../payments-api.ts';
import { type DailyUsage, DemoError, type Limits } from './limits.ts';

export interface SandboxState {
  payments: Payment[];
  deadLetters: DeadLetter[];
  questionsLeft: number;
}

export type StreamEvent =
  | AgentEvent
  | { type: 'approval_needed'; approvalId: string; name: string; args: Record<string, unknown>; deadLetter?: DeadLetter }
  | { type: 'answer'; text: string; steps: number; tokens: number }
  | ({ type: 'state' } & SandboxState)
  | { type: 'error'; message: string };

interface Turn {
  send: (event: StreamEvent) => void;
  signal: AbortSignal;
}

/** One visitor's private copy of the payment system, with an agent that works on it. */
export class Sandbox {
  readonly id = randomUUID();
  readonly visitor: string;
  lastUsed = 0;
  private readonly api = new FixturePaymentsApi();
  private readonly limits: Limits;
  private readonly usage: DailyUsage;
  private readonly llm: Llm;
  private tools?: McpToolHost;
  private agent?: Agent;
  private history: Message[] = [];
  private questions = 0;
  private turn?: Turn;
  private pending?: { id: string; settle: (approved: boolean) => void };

  constructor(visitor: string, llm: Llm, usage: DailyUsage, limits: Limits) {
    this.visitor = visitor;
    this.llm = llm;
    this.usage = usage;
    this.limits = limits;
  }

  get busy(): boolean {
    return this.turn !== undefined;
  }

  async state(): Promise<SandboxState> {
    return {
      payments: await this.api.listPayments({}),
      deadLetters: await this.api.deadLetters(),
      questionsLeft: this.limits.questionsPerSandbox - this.questions,
    };
  }

  /** Checks every limit and counts the question. Throws before anything is spent. */
  reserveQuestion(question: unknown): string {
    if (typeof question !== 'string' || !question.trim()) throw new DemoError(400, 'Write a question first.');
    if (question.length > this.limits.questionChars) {
      throw new DemoError(400, `Keep the question under ${this.limits.questionChars} characters.`);
    }
    if (this.busy) throw new DemoError(409, 'The agent is still working on your last question.');
    if (this.questions >= this.limits.questionsPerSandbox) {
      throw new DemoError(429, 'This conversation is full. Start over to ask more.');
    }
    this.usage.takeQuestion(this.visitor);
    this.questions += 1;
    return question.trim();
  }

  async ask(question: string, turn: Turn): Promise<void> {
    this.turn = turn;
    try {
      const run = await (await this.getAgent()).ask(question, this.history);
      this.history = run.messages;
      turn.send({
        type: 'answer',
        text: run.answer,
        steps: run.steps,
        tokens: run.usage.inputTokens + run.usage.outputTokens,
      });
    } finally {
      this.turn = undefined;
    }
  }

  answerApproval(approvalId: unknown, approved: boolean): void {
    if (!this.pending || this.pending.id !== approvalId) {
      throw new DemoError(409, 'That request is no longer waiting for an answer.');
    }
    this.pending.settle(approved);
  }

  async close(): Promise<void> {
    await this.tools?.close();
  }

  private async getAgent(): Promise<Agent> {
    if (this.agent) return this.agent;
    this.tools = await inMemoryToolHost(this.api);
    this.agent = new Agent({
      llm: {
        complete: async (messages, tools) => {
          this.turn?.signal.throwIfAborted();
          this.usage.assertBudget();
          const reply = await this.llm.complete(messages, tools);
          this.usage.addTokens((reply.usage?.inputTokens ?? 0) + (reply.usage?.outputTokens ?? 0));
          return reply;
        },
      },
      tools: this.tools,
      maxSteps: 6,
      approve: (call) => this.askVisitor(call),
      onEvent: (event) => this.turn?.send(event),
    });
    return this.agent;
  }

  /** No answer in time, or a closed page, counts as "no". */
  private async askVisitor({ name, args }: { name: string; args: Record<string, unknown> }): Promise<boolean> {
    const turn = this.turn;
    if (!turn || turn.signal.aborted) return false;
    const deadLetter = (await this.api.deadLetters()).find((d) => d.id === args.messageId);
    return new Promise((resolve) => {
      const settle = (approved: boolean) => {
        clearTimeout(timer);
        turn.signal.removeEventListener('abort', onAbort);
        this.pending = undefined;
        resolve(approved);
      };
      const onAbort = () => settle(false);
      const timer = setTimeout(() => settle(false), this.limits.approvalMs);
      turn.signal.addEventListener('abort', onAbort);
      this.pending = { id: randomUUID(), settle };
      turn.send({ type: 'approval_needed', approvalId: this.pending.id, name, args, deadLetter });
    });
  }
}

export class Sandboxes {
  private readonly items = new Map<string, Sandbox>();
  private readonly limits: Limits;
  private readonly usage: DailyUsage;
  private readonly llm: Llm;
  private readonly now: () => number;

  constructor(llm: Llm, usage: DailyUsage, limits: Limits, now: () => number = Date.now) {
    this.llm = llm;
    this.usage = usage;
    this.limits = limits;
    this.now = now;
  }

  create(visitor: string): Sandbox {
    this.dropIdle();
    const own = [...this.items.values()].filter((s) => s.visitor === visitor);
    if (own.length >= this.limits.sandboxesPerVisitor) this.dropOldest(own);
    if (this.items.size >= this.limits.sandboxes) this.dropOldest([...this.items.values()]);
    const sandbox = new Sandbox(visitor, this.llm, this.usage, this.limits);
    sandbox.lastUsed = this.now();
    this.items.set(sandbox.id, sandbox);
    return sandbox;
  }

  get(id: string): Sandbox {
    this.dropIdle();
    const sandbox = this.items.get(id);
    if (!sandbox) throw new DemoError(404, 'This conversation has expired. Start over to continue.');
    sandbox.lastUsed = this.now();
    return sandbox;
  }

  private dropIdle(): void {
    for (const sandbox of this.items.values()) {
      if (!sandbox.busy && this.now() - sandbox.lastUsed > this.limits.idleMs) this.drop(sandbox);
    }
  }

  private dropOldest(candidates: Sandbox[]): void {
    const idle = candidates.filter((s) => !s.busy).sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if (!idle) throw new DemoError(503, 'The demo is busy. Try again in a minute.');
    this.drop(idle);
  }

  private drop(sandbox: Sandbox): void {
    this.items.delete(sandbox.id);
    void sandbox.close();
  }
}
