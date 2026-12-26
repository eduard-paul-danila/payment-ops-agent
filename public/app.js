const $ = (id) => document.getElementById(id);
const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const LOOKUPS = {
  list_payments: () => 'Listed payments',
  get_payment_history: (args) => `Read the history of ${args.paymentId ?? 'a payment'}`,
  list_dead_letters: () => 'Checked for stuck messages',
  retry_dead_letter: () => 'Sent the stuck message again',
};
const STATUS = { succeeded: 'good', failed: 'bad', refunded: 'muted', pending: 'muted' };

let sandbox;
let busy = false;
let questionsLeft = 0;

const money = (minor, currency) => new Intl.NumberFormat('en', { style: 'currency', currency }).format(minor / 100);

/** The model writes light Markdown. Only bold and code are shown; everything stays text, never HTML. */
function richText(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part) => {
    if (part.startsWith('**') && part.length > 4) return el('strong', '', part.slice(2, -2));
    if (part.startsWith('`') && part.length > 2) return el('code', '', part.slice(1, -1));
    return part;
  });
}

function pretty(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

async function post(path, body = {}) {
  const response = await fetch(`/api/sandboxes${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const { message } = await response.json().catch(() => ({}));
    throw new Error(message ?? 'The demo did not answer. Try again in a moment.');
  }
  return response;
}

function showState(state) {
  questionsLeft = state.questionsLeft;
  $('left').textContent = questionsLeft
    ? `${questionsLeft} ${questionsLeft === 1 ? 'question' : 'questions'} left in this conversation.`
    : 'This conversation is full. Start over to ask more.';
  $('payments').replaceChildren(
    ...state.payments.map((p) =>
      el('li', '',
        el('div', '', el('code', '', p.id), el('small', '', p.provider)),
        el('div', 'amount', money(p.amountMinor, p.currency), el('span', `tag ${STATUS[p.status]}`, p.status)))),
  );
  $('stuck').replaceChildren(
    ...(state.deadLetters.length
      ? state.deadLetters.map((d) =>
          el('li', '', el('div', '', el('code', '', d.id), el('small', '', `${d.payload.paymentId} ${d.payload.status}, failed ${d.attempts} times`))))
      : [el('li', 'muted', 'None. Every system is up to date.')]),
  );
}

function setBusy(value) {
  busy = value;
  const blocked = busy || !sandbox || questionsLeft === 0;
  $('send').disabled = blocked;
  $('reset').disabled = busy;
  for (const button of $('suggestions').children) button.disabled = blocked;
}

function approvalCard(event) {
  const id = sandbox;
  const card = el('div', 'approval', el('p', 'asked', 'The agent wants to send a stuck message again.'));
  const letter = event.deadLetter;
  card.append(el('p', '', letter
    ? `It tells the other systems that ${letter.payload.paymentId} (${money(letter.payload.amountMinor, letter.payload.currency)}) ${letter.payload.status}. Nothing is sent unless you approve.`
    : `Message ${event.args.messageId} does not exist, so this will fail.`));
  const answer = async (approved) => {
    for (const button of card.querySelectorAll('button')) button.disabled = true;
    try {
      await post(`/${id}/approvals`, { approvalId: event.approvalId, approved });
    } catch (error) {
      card.append(el('p', 'error', error.message));
    }
  };
  const yes = el('button', 'primary', 'Approve');
  const no = el('button', '', 'Reject');
  yes.addEventListener('click', () => answer(true));
  no.addEventListener('click', () => answer(false));
  card.append(el('div', '', yes, no));
  return card;
}

async function ask(question) {
  if (busy || !sandbox) return;
  setBusy(true);
  $('question').value = '';
  const trace = el('ul', 'trace');
  const waiting = el('p', 'muted', 'Thinking…');
  const turn = el('div', 'turn', el('p', 'asked', question), trace, waiting);
  $('log').append(turn);
  turn.scrollIntoView({ block: 'nearest' });
  let card;
  let lastCall;
  let finished = false;

  const fail = (message) => {
    finished = true;
    waiting.before(el('p', 'error', message));
  };
  const on = {
    tool_call: (event) => { lastCall = event; },
    tool_result: ({ name, result }) => {
      const label = result.isError ? `${name} failed` : (LOOKUPS[name]?.(lastCall.args) ?? name);
      trace.append(el('li', '', el('details', '', el('summary', result.isError ? 'bad' : '', label), el('pre', '', pretty(result.text)))));
    },
    approval_needed: (event) => {
      card = approvalCard(event);
      waiting.hidden = true;
      waiting.before(card);
      // Focus the question, not a button, so a stray Enter cannot approve it.
      card.tabIndex = -1;
      card.focus();
    },
    approval: ({ approved }) => {
      card?.remove();
      waiting.hidden = false;
      trace.append(el('li', approved ? 'good' : 'bad', approved ? 'You approved the change' : 'Not approved, so nothing was sent'));
    },
    answer: ({ text, steps, tokens }) => {
      finished = true;
      waiting.before(el('p', 'answer', ...richText(text)));
      waiting.before(el('p', 'cost', `${steps} model ${steps === 1 ? 'call' : 'calls'}, ${tokens.toLocaleString('en')} tokens`));
    },
    state: showState,
    error: ({ message }) => fail(message),
  };

  try {
    const response = await post(`/${sandbox}/questions`, { question });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const parts = (buffer + value).split('\n\n');
      buffer = parts.pop();
      for (const part of parts) {
        const event = JSON.parse(part.slice('data: '.length));
        on[event.type]?.(event);
      }
    }
    if (!finished) fail('The connection was lost. Ask again.');
  } catch (error) {
    if (!finished) fail(error.message);
  }
  card?.remove();
  waiting.remove();
  setBusy(false);
}

async function start() {
  $('log').replaceChildren();
  sandbox = undefined;
  setBusy(true);
  try {
    const { id, ...state } = await (await post('')).json();
    sandbox = id;
    showState(state);
  } catch (error) {
    $('log').append(el('p', 'error', error.message));
  }
  setBusy(false);
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  const question = $('question').value.trim();
  if (question) ask(question);
});
$('suggestions').addEventListener('click', (event) => {
  if (event.target.tagName === 'BUTTON') ask(event.target.textContent);
});
$('reset').addEventListener('click', start);
start();
