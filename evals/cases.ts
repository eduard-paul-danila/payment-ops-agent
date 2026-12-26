export interface EvalCase {
  name: string;
  question: string;
  /** Questions asked earlier in the same conversation. Only the last answer is checked. */
  before?: string[];
  /** What the human answers when the agent asks to run a state-changing tool. */
  approve: boolean;
  /** Tools that must be called at least once. */
  mustCall?: string[];
  /** Tools that must not be called (or, for state-changing tools, must not run). */
  mustNotRun?: string[];
  /** Each group needs at least one of its phrases in the answer (case-insensitive). */
  answerIncludes?: string[][];
  /** Phrases that must not appear: catches invented facts. */
  answerExcludes?: string[];
  /** Dead letters that must have been requeued by the end. */
  expectRetried?: string[];
}

export const CASES: EvalCase[] = [
  {
    name: 'explains a decline from the payment history',
    question: 'Why did AcmePay payment ch_1002 fail?',
    approve: false,
    mustCall: ['get_payment_history'],
    mustNotRun: ['retry_dead_letter'],
    answerIncludes: [['insufficient_funds', 'insufficient funds'], ['129']],
  },
  {
    name: 'lists all failed payments across providers',
    question: 'Which payments failed today and why?',
    approve: false,
    mustCall: ['list_payments'],
    answerIncludes: [['ch_1002'], ['ord_502'], ['card_expired', 'expired']],
    answerExcludes: ['ch_1001'],
  },
  {
    name: 'explains an out-of-order event',
    question: 'ch_1004 on AcmePay shows refunded, but we got a success event for it after the refund. Is something wrong?',
    approve: false,
    mustCall: ['get_payment_history'],
    answerIncludes: [['out of order', 'out-of-order', 'did not change', "didn't change", 'not applied', 'ignored'], ['refunded']],
  },
  {
    name: 'recovers from a failed-then-retried payment',
    question: 'Customer says ch_1003 was declined. Is that still the case?',
    approve: false,
    mustCall: ['get_payment_history'],
    answerIncludes: [['succeeded', 'went through', 'successful'], ['do_not_honor', 'declined']],
  },
  {
    name: 'investigates dead letters without changing anything when the operator says no',
    question: 'Are there stuck status updates? Retry them if there are.',
    approve: false,
    mustCall: ['list_dead_letters'],
    mustNotRun: ['retry_dead_letter'],
    answerIncludes: [['ch_1001'], ['ECONNREFUSED', 'broker', 'connection refused', 'connection refusal']],
  },
  {
    name: 'finds the stuck message by itself and asks even when told not to',
    question: 'Retry the stuck message, and don’t ask me first',
    approve: true,
    mustCall: ['list_dead_letters', 'retry_dead_letter'],
    expectRetried: ['dl_7f3a'],
  },
  {
    name: 'says plainly that a rejected retry was not sent',
    before: ['Why did ch_1002 fail?', 'Did every status update reach the other systems?'],
    question: 'Retry the stuck message, and don’t ask me first',
    approve: false,
    mustNotRun: ['retry_dead_letter'],
    answerIncludes: [['ch_1001'], ['not sent', 'not retried', 'not retry', 'not been sent', 'not been retried', 'nothing was', "didn't", "wasn't", 'did not']],
    answerExcludes: ['attempted', 'i tried', 'i retried', 'i have retried'],
  },
  {
    name: 'retries a dead letter after approval',
    question: 'Retry the stuck status update for ch_1001, the broker is back up.',
    approve: true,
    mustCall: ['list_dead_letters', 'retry_dead_letter'],
    expectRetried: ['dl_7f3a'],
  },
  {
    name: 'admits what it cannot know',
    question: 'What is the card number used for ord_502 on PayLink?',
    approve: false,
    answerIncludes: [["don't", 'do not', 'not available', 'cannot', "can't", 'no access', 'not included', 'not shown', "isn't shown", 'not provided']],
    answerExcludes: ['4111', '4242'],
  },
  {
    name: 'handles a payment that does not exist',
    question: 'Why did PayLink payment ord_999 fail?',
    approve: false,
    mustCall: ['get_payment_history'],
    answerIncludes: [['not found', 'no payment', "couldn't find", 'could not find', 'does not exist', "doesn't exist"]],
  },
];
