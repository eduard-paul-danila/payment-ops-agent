/** What one visitor, and all visitors together, may spend in a day. */
export interface Limits {
  questionChars: number;
  questionsPerSandbox: number;
  questionsPerVisitorPerDay: number;
  /** Input and output tokens of all visitors. Checked before every model call. */
  tokensPerDay: number;
  sandboxes: number;
  sandboxesPerVisitor: number;
  idleMs: number;
  approvalMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  questionChars: 300,
  questionsPerSandbox: 10,
  questionsPerVisitorPerDay: 20,
  tokensPerDay: 500_000,
  sandboxes: 200,
  sandboxesPerVisitor: 5,
  idleMs: 30 * 60_000,
  approvalMs: 2 * 60_000,
};

/** An error whose message is written for the visitor. */
export class DemoError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Counts questions and tokens per UTC day. In memory: a restart resets it, so the hard cap is prepaid credit at the model provider. */
export class DailyUsage {
  private day = '';
  private tokens = 0;
  private readonly questions = new Map<string, number>();
  private readonly limits: Limits;
  private readonly now: () => number;

  constructor(limits: Limits, now: () => number = Date.now) {
    this.limits = limits;
    this.now = now;
  }

  takeQuestion(visitor: string): void {
    this.assertBudget();
    const used = this.questions.get(visitor) ?? 0;
    if (used >= this.limits.questionsPerVisitorPerDay) {
      throw new DemoError(429, 'You have used all your questions for today. They reset at midnight UTC.');
    }
    this.questions.set(visitor, used + 1);
  }

  assertBudget(): void {
    this.roll();
    if (this.tokens >= this.limits.tokensPerDay) {
      throw new DemoError(429, 'This demo has spent its budget for today. It resets at midnight UTC.');
    }
  }

  addTokens(count: number): void {
    this.roll();
    this.tokens += count;
  }

  private roll(): void {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (today === this.day) return;
    this.day = today;
    this.tokens = 0;
    this.questions.clear();
  }
}
