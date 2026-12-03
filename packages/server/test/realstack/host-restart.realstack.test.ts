// Todoist 6j4P6q7GVqmR2pcj — Host restart keeps work running (D19).
import { expect } from 'vitest';
import { check, TODOIST, type Ctx } from './checklist.js';
import {
  messages,
  mentioning,
  userCount,
  until,
  waitStatus,
  sendAndSettle,
  sleep,
} from './harness.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Restart the host twice, gracefully as a self-update does, in the middle of one long turn. */
async function twoRestartsDuringOneTurn(c: Ctx, warmFirst: boolean): Promise<void> {
  const { st } = c;
  const { s, chat } = await c.newChat();
  if (warmFirst) {
    await sendAndSettle(s, chat, 'warm up', 'L0');
  }
  const text = '[hold:long] a long turn';
  s.send(chat, text, 'L1');
  await until('the provider to be mid-turn', 30_000, () =>
    st.received().some((r) => r.text === text),
  );
  const providerPid = st.received().find((r) => r.text === text)!.pid;
  for (const n of [1, 2]) {
    await st.restartHostGraceful();
    await sleep(2_500);
    c.note(`after restart ${n}: provider process alive`, alive(providerPid));
    c.note(`after restart ${n}: chat status`, s.status(chat));
    expect(alive(providerPid), `the provider process survives restart ${n}`).toBe(true);
  }
  st.release('long');
  await until('the turn to finish', 60_000, () =>
    s.frames('chat.message', chat).some((m) => m.content === `reply: ${text}`),
  );
  await waitStatus(s, chat, 'idle', 30_000);
  const page = await s.history(chat);
  c.note('status run', s.statusRun(chat));
  c.note('record', messages(page.entries));
  c.note(
    'provider received',
    st.received().map((r) => `${r.pid}:${r.text}`),
  );
  c.note('interrupted entries', mentioning(page.entries, /interrupt/i));
  expect(s.statusRun(chat)).not.toContain('interrupted');
  expect(s.statusRun(chat)).not.toContain('failed');
  expect(mentioning(page.entries, /interrupt/i)).toHaveLength(0);
  expect(userCount(page.entries, text), 'the message is in the record once').toBe(1);
  const got = st.received().filter((r) => r.text === text);
  expect(got, 'the provider received the message once').toHaveLength(1);
  expect(got[0]!.pid, 'one provider process did the whole turn').toBe(providerPid);
}

check(
  'H1',
  'restart the host twice during one long turn: it finishes untouched, no Interrupted, no repeated message, the provider process is the same',
  TODOIST.hostRestart,
  (c) => twoRestartsDuringOneTurn(c, true),
);

check(
  'H2',
  "restart the host twice during a spawned chat's first turn: it finishes untouched, no Interrupted, no repeated message",
  TODOIST.hostRestart,
  (c) => twoRestartsDuringOneTurn(c, false),
);

check('H3', 'a terminal survives a host restart', TODOIST.hostRestart, async (c) => {
  const { st } = c;
  const { s } = await c.newChat();
  const sessionId = 'term-1';
  s.raw({ type: 'patch.terminal.open', sessionId, hostId: st.hostId, folder: st.folder });
  await until('the terminal to open', 20_000, () => s.frames('patch.terminal.ready').length > 0);
  const out = (): string =>
    s
      .frames('patch.terminal.output')
      .filter((o) => o.sessionId === sessionId)
      .map((o) => o.data)
      .join('');
  s.raw({ type: 'patch.terminal.input', sessionId, data: 'echo shellpid-$$-end\n' });
  await until('the shell to answer', 20_000, () => /shellpid-(\d+)-end/.test(out()));
  const shellPid = Number(/shellpid-(\d+)-end/.exec(out())![1]);
  await st.restartHostGraceful();
  await sleep(2_000);
  c.note('shell pid', shellPid);
  c.note('shell alive after restart', alive(shellPid));
  expect(alive(shellPid)).toBe(true);
  s.raw({ type: 'patch.terminal.input', sessionId, data: 'echo afterrestart-$$-end\n' });
  await until('the same shell to answer after the restart', 20_000, () =>
    out().includes(`afterrestart-${shellPid}-end`),
  );
});

check('H4', 'a watch survives a host restart', TODOIST.hostRestart, async (c) => {
  const { st } = c;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'hello', 'L0');
  const started = await st.hostControl('POST', '/internal/watch', {
    chatId: chat,
    command: 'sleep 4242',
    description: 'realstack watch',
    timeoutSec: 600,
  });
  c.note('watch start answer', `${started.status} ${JSON.stringify(started.body).slice(0, 200)}`);
  expect(started.status).toBeLessThan(300);
  const before = await st.processes('sleep 4242');
  expect(before.length).toBeGreaterThan(0);
  await st.restartHostGraceful();
  await sleep(2_000);
  const after = await st.processes('sleep 4242');
  c.note('watch process before/after', { before, after });
  expect(after).toEqual(before);
  const list = await st.hostControl<unknown>('GET', `/internal/watch?chatId=${chat}`);
  c.note('watch list after restart', JSON.stringify(list.body).slice(0, 300));
  expect(JSON.stringify(list.body)).toContain('realstack watch');
});

check(
  'H5',
  'at host start only chats with live or owed work are loaded',
  TODOIST.hostRestart,
  async (c) => {
    const { st } = c;
    const idle: string[] = [];
    let s;
    for (let i = 0; i < 3; i++) {
      const made = await c.newChat();
      s = made.s;
      await sendAndSettle(made.s, made.chat, `idle chat ${i}`, `L${i}`);
      idle.push(made.chat);
    }
    const busy = await st.spawnChat();
    s!.follow(busy);
    s!.send(busy, '[hold:busy] still working', 'LB');
    await until('the busy turn to start', 30_000, () =>
      st.received().some((r) => r.text.includes('still working')),
    );
    await st.restartHostGraceful();
    await sleep(3_000);
    const lines = st.logGrep('host', /chat_state hydrated/);
    c.note('host start log', lines);
    const last = lines.at(-1) ?? '';
    const count = Number(/"count":(\d+)/.exec(last)?.[1] ?? NaN);
    c.note('chats loaded at the last start', count);
    expect(count, 'only the chat with a live turn is loaded').toBe(1);
  },
);

/** A message sent just as a turn ends, and the host restarted straight after: both answered once, the chat ends idle. */
async function sendAsTurnEndsThenRestart(c: Ctx): Promise<void> {
  const { st } = c;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'warm up', 'L0');
  s.send(chat, 'first', 'L1');
  await until('the first answer to start arriving', 45_000, () =>
    s.frames('chat.message', chat).some((m) => m.content === 'reply: first'),
  );
  s.send(chat, 'second', 'L2');
  await st.restartHostGraceful();
  await until('the second answer', 60_000, () =>
    s.frames('chat.message', chat).some((m) => m.content === 'reply: second'),
  );
  await waitStatus(s, chat, 'idle', 30_000);
  await sleep(2_000);
  const page = await s.history(chat);
  c.note('status run', s.statusRun(chat));
  c.note('record', messages(page.entries));
  expect(userCount(page.entries, 'first')).toBe(1);
  expect(userCount(page.entries, 'second')).toBe(1);
  expect(st.received().filter((r) => r.text === 'second')).toHaveLength(1);
  expect(mentioning(page.entries, /interrupted/i), 'no false "interrupted" line').toEqual([]);
  expect(s.status(chat)).toBe('idle');
}

for (let i = 1; i <= 10; i++) {
  check(
    `RC${i}`,
    `send as a turn ends, then restart the host: repeat ${i} of 10`,
    TODOIST.hostRestart,
    sendAsTurnEndsThenRestart,
  );
}

/**
 * A message sent as a turn ends, the host killed straight after, the moment swept across
 * the turn-end window: each message reaches the provider once, the chat ends idle, and
 * whatever the record says about an interruption is captured.
 */
async function sendRacingTurnEndThenKill(c: Ctx, n: number): Promise<void> {
  const { st } = c;
  const i = n % 20;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'warm up', 'L0');
  const a = `[hold:rk${n}] A${i}`;
  s.send(chat, a, 'LA');
  await until(
    'A at the provider',
    30_000,
    () => st.received().filter((r) => r.text === a).length === 1,
  );
  st.release(`rk${n}`);
  await sleep(i * 6);
  s.send(chat, `B${i}`, 'LB');
  await sleep((i * 7) % 40);
  await st.killHost();
  await st.startHost();
  await until('B answered', 90_000, () =>
    s.frames('chat.message', chat).some((m) => m.content === `reply: B${i}`),
  );
  await waitStatus(s, chat, 'idle', 30_000);
  await sleep(3_000);
  const page = await s.history(chat);
  c.note('status run', s.statusRun(chat));
  c.note('record', messages(page.entries));
  c.note('interrupted entries', mentioning(page.entries, /interrupted/i));
  c.note('host log', st.logTail('host', 60).replace(/\n/g, ' | ').slice(0, 6000));
  expect(st.received().filter((r) => r.text === `B${i}`)).toHaveLength(1);
  expect(userCount(page.entries, `B${i}`)).toBe(1);
  expect(mentioning(page.entries, /interrupted/i), 'no false "interrupted" line').toEqual([]);
  expect(s.status(chat)).toBe('idle');
}

for (let i = 0; i < Number(process.env['RK_N'] ?? 20); i++) {
  check(`RK${i}`, `send racing a turn's end, host killed: repeat ${i}`, TODOIST.hostRestart, (c) =>
    sendRacingTurnEndThenKill(c, i),
  );
}
