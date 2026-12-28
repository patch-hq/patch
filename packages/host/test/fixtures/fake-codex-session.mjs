#!/usr/bin/env node
// A stand-in for a long-lived `codex app-server --stdio`, speaking the shapes the
// real one does (verified against codex-cli 0.154.0): `turn/start` answers with the
// turn, then `turn/started` and the `userMessage` item carrying the message's
// `clientId`; `turn/steer` while a turn runs joins it, its `userMessage` item coming
// only when the turn gets to it; with no turn running it answers `no active turn to
// steer`; `turn/interrupt` ends the turn `interrupted`.
//
// A turn works through its inputs in order. Each takes until the file
// `release-<first word of its text>` appears in $CODEX_HOME, so a test decides
// exactly when it finishes. The word `ask` makes the input ask for an approval first;
// `limit` ends the turn failed with the usage-limit error. Every turn/start,
// turn/steer and turn/interrupt received is appended to `received.jsonl` there.
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const home = process.env.CODEX_HOME;
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const THREAD = 'th1';
let turn; // { id, inputs: [{uuid, word}], at, timer, asked }
let turnN = 0;
let itemN = 0;

const textOf = (params) => params.input.at(-1).text;
const wordOf = (text) => text.split(/\s+/).find((w) => w !== '' && !w.startsWith('[')) ?? '';
const note = (method, params) =>
  appendFileSync(join(home, 'received.jsonl'), `${JSON.stringify({ method, params })}\n`);
const event = (method, params) => say({ method, params: { threadId: THREAD, ...params } });
const item = (method, i) => event(method, { turnId: turn?.id, item: i });
const userItem = (input) => {
  const i = { type: 'userMessage', id: `u${++itemN}`, clientId: input.uuid, content: [] };
  item('item/started', i);
  item('item/completed', i);
};

function begin(input) {
  turn.at = input;
  userItem(input);
  if (input.word === 'limit') return end('failed');
  turn.timer = setInterval(() => {
    if (turn.at.word === 'ask' && !turn.asked) {
      turn.asked = true;
      turn.waiting = true;
      say({
        id: 900,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: THREAD, turnId: turn.id, command: 'ls' },
      });
    }
    if (turn.waiting || !existsSync(join(home, `release-${turn.at.word}`))) return;
    clearInterval(turn.timer);
    const done = {
      type: 'agentMessage',
      id: `a${++itemN}`,
      text: turn.answer ?? `done ${turn.at.word}`,
    };
    item('item/started', { ...done, text: '' });
    item('item/completed', done);
    const next = turn.inputs.shift();
    if (next) begin(next);
    else end('completed');
  }, 20);
}

function end(status) {
  clearInterval(turn.timer);
  const done = {
    id: turn.id,
    status,
    items: [],
    ...(status === 'failed'
      ? {
          error: { message: 'You have hit your usage limit', codexErrorInfo: 'usageLimitExceeded' },
        }
      : {}),
  };
  event('turn/completed', { turn: done });
  turn = undefined;
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return say({ id: m.id, result: {} });
  if (m.method === 'hooks/list') {
    const key = '/<session-flags>/config.toml:pre_tool_use:0:0';
    const hooks = [{ key, enabled: true, trustStatus: 'trusted' }];
    return say({ id: m.id, result: { data: [{ hooks }] } });
  }
  if (m.method === 'thread/start' || m.method === 'thread/resume') {
    const id = m.params.threadId ?? THREAD;
    return say({ id: m.id, result: { thread: { id, path: `/fake/${id}` } } });
  }
  if (m.method === 'turn/start') {
    note(m.method, m.params);
    // With an output schema, Codex's last message is the answer as JSON.
    const answer = m.params.outputSchema && JSON.stringify({ answer: 'Photo triage' });
    turn = { id: `t${++turnN}`, inputs: [], answer };
    say({ id: m.id, result: { turn: { id: turn.id, items: [], status: 'inProgress' } } });
    event('turn/started', { turn: { id: turn.id, status: 'inProgress' } });
    return begin({ uuid: m.params.clientUserMessageId, word: wordOf(textOf(m.params)) });
  }
  if (m.method === 'turn/steer') {
    note(m.method, m.params);
    if (!turn)
      return say({ id: m.id, error: { code: -32600, message: 'no active turn to steer' } });
    if (m.params.expectedTurnId !== turn.id)
      return say({
        id: m.id,
        error: {
          code: -32600,
          message: `expected active turn id \`${m.params.expectedTurnId}\` but found \`${turn.id}\``,
        },
      });
    turn.inputs.push({ uuid: m.params.clientUserMessageId, word: wordOf(textOf(m.params)) });
    return say({ id: m.id, result: { turnId: turn.id } });
  }
  if (m.method === 'turn/interrupt') {
    note(m.method, m.params);
    if (!turn)
      return say({ id: m.id, error: { code: -32600, message: 'no active turn to interrupt' } });
    say({ id: m.id, result: {} });
    return end('interrupted');
  }
  if (m.id === 900 && m.method === undefined && turn) turn.waiting = false;
});
