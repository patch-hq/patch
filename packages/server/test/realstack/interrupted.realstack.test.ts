// Todoist 6j4P6qF559wpfMcj — A turn cut off with its machine is reported stopped; Continue carries it on.
import { expect } from 'vitest';
import { check, TODOIST, type Ctx } from './checklist.js';
import { messages, userCount, until, waitStatus, sleep } from './harness.js';

const ORIGINAL = '[hold:never] work that gets cut off';

/** A turn is mid-flight, then its process and the host die together, as a machine does. */
async function cutOffTurn(c: Ctx) {
  const { st } = c;
  const { s, chat } = await c.newChat();
  s.send(chat, ORIGINAL, 'L1');
  await until('the provider to be mid-turn', 30_000, () =>
    st.received().some((r) => r.text === ORIGINAL),
  );
  await st.killTurnProcesses();
  await st.killHost();
  await st.startHost();
  return { s, chat };
}

check(
  'I1',
  "kill a turn's process and the host: the chat reads failed (turn_stopped) and nothing is sent to the provider",
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await cutOffTurn(c);
    await waitStatus(s, chat, 'failed', 45_000);
    await sleep(5_000);
    c.note('status run', s.statusRun(chat));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(s.status(chat)).toBe('failed');
    expect(st.received(), 'nothing new went to the provider').toHaveLength(1);
  },
);

check(
  'I2',
  'press Continue: exactly one visible carry-on message (the Continue), the original message once in the record and once in what the provider received',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await cutOffTurn(c);
    await waitStatus(s, chat, 'failed', 45_000);
    await sleep(5_000); // a person presses Continue seconds later, not in the same instant
    s.pressContinue(chat);
    await until('the provider to receive the Continue', 45_000, () => st.received().length >= 2);
    await waitStatus(s, chat, 'idle', 45_000);
    const page = await s.history(chat);
    const continues = page.entries.filter(
      (e) => e['type'] === 'chat.message' && e['role'] === 'user' && e['content'] !== ORIGINAL,
    );
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(continues, 'one visible carry-on message in the record').toHaveLength(1);
    expect(userCount(page.entries, ORIGINAL), 'original in the record once').toBe(1);
    expect(
      st.received().filter((r) => r.text === ORIGINAL),
      'original to the provider once',
    ).toHaveLength(1);
    expect(st.received().map((r) => r.text)).toEqual([ORIGINAL, String(continues[0]?.['content'])]);
  },
);

check(
  'I3',
  'two surfaces pressing Continue at the same moment: one Continue reaches the provider',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await cutOffTurn(c);
    await waitStatus(s, chat, 'failed', 45_000);
    s.pressContinue(chat);
    s.pressContinue(chat);
    await until('the provider to receive the Continue', 60_000, () => st.received().length >= 2);
    await waitStatus(s, chat, 'idle', 45_000);
    await sleep(3_000);
    expect(st.received().map((r) => r.text)).toEqual([ORIGINAL, 'Continue']);
  },
);

check(
  'I4',
  'cut off, then the host restarts again before anyone presses Continue: the chat still reads failed and Continue works',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await cutOffTurn(c);
    await waitStatus(s, chat, 'failed', 45_000);
    await sleep(35_000);
    await st.killHost();
    await st.startHost();
    await sleep(4_000);
    await waitStatus(s, chat, 'failed', 45_000);
    s.pressContinue(chat);
    await until('the provider to receive the Continue', 45_000, () => st.received().length >= 2);
    await waitStatus(s, chat, 'idle', 45_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    expect(userCount(page.entries, ORIGINAL), 'original once').toBe(1);
    expect(st.received().filter((r) => r.text === ORIGINAL)).toHaveLength(1);
    expect(st.received().map((r) => r.text)[1]).toBe('Continue');
  },
);
