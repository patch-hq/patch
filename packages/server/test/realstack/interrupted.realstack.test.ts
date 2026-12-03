// Todoist 6j4P6qF559wpfMcj — Interrupted turns and Continue (D22, D7).
import { expect } from 'vitest';
import { check, TODOIST, type Ctx } from './checklist.js';
import { messages, mentioning, userCount, until, waitStatus, sleep } from './harness.js';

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
  "kill a turn's process and the host: the chat reads interrupted and nothing is sent to the provider",
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await cutOffTurn(c);
    await waitStatus(s, chat, 'interrupted', 45_000);
    await sleep(5_000);
    c.note('status run', s.statusRun(chat));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(s.status(chat)).toBe('interrupted');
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
    await waitStatus(s, chat, 'interrupted', 45_000);
    await sleep(5_000); // a person presses Continue seconds later, not in the same instant
    s.pressContinue(chat);
    await until('the provider to receive the Continue', 45_000, () => st.received().length >= 2);
    await waitStatus(s, chat, 'idle', 45_000);
    const page = await s.history(chat);
    // The visible carry-on message: the one user message that is not the original.
    const continues = page.entries.filter(
      (e) => e['type'] === 'chat.message' && e['role'] === 'user' && e['content'] !== ORIGINAL,
    );
    c.note(
      'the visible continue message',
      continues.map((e) => e['content']),
    );
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    c.note('interrupted line in record', mentioning(page.entries, /interrupted/i).length);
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
  'with auto-continue on, the same turn continues by itself the same way',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    await st.setSetting({ autoContinueInterrupted: true });
    const { s, chat } = await cutOffTurn(c);
    await until(
      'the provider to receive the Continue without anyone pressing it',
      60_000,
      () => st.received().length >= 2,
    );
    await waitStatus(s, chat, 'idle', 45_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    const continues = page.entries.filter(
      (e) => e['type'] === 'chat.message' && e['role'] === 'user' && e['content'] !== ORIGINAL,
    );
    c.note(
      'the visible continue message',
      continues.map((e) => e['content']),
    );
    expect(continues, 'one visible carry-on message in the record').toHaveLength(1);
    expect(st.received().map((r) => r.text)).toEqual([ORIGINAL, String(continues[0]?.['content'])]);
    expect(userCount(page.entries, ORIGINAL)).toBe(1);
    expect(st.received().filter((r) => r.text === ORIGINAL)).toHaveLength(1);
  },
);

async function autoContinueAndTwoPresses(c: Ctx): Promise<void> {
  const { st } = c;
  await st.setSetting({ autoContinueInterrupted: true });
  const { s, chat } = await cutOffTurn(c);
  s.pressContinue(chat);
  s.pressContinue(chat);
  await until('the provider to receive the Continue', 60_000, () => st.received().length >= 2);
  await waitStatus(s, chat, 'idle', 45_000);
  await sleep(3_000);
  const page = await s.history(chat);
  const continues = page.entries.filter(
    (e) => e['type'] === 'chat.message' && e['role'] === 'user' && e['content'] !== ORIGINAL,
  );
  expect(continues, 'one visible Continue in the record').toHaveLength(1);
  expect(continues[0]?.['content']).toBe('Continue');
  expect(st.received().map((r) => r.text)).toEqual([ORIGINAL, 'Continue']);
}

check(
  'I4',
  'auto-continue on and a surface pressing Continue at the same moment: one Continue reaches the provider',
  TODOIST.interrupted,
  autoContinueAndTwoPresses,
);

for (let i = 1; i <= 20; i++) {
  check(`I4x${i}`, `I4 repeat ${i} of 20`, TODOIST.interrupted, autoContinueAndTwoPresses);
}

check(
  'I5',
  'cut off, then the host restarts again before anyone presses Continue: the chat still reads interrupted and Continue works',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await cutOffTurn(c);
    await waitStatus(s, chat, 'interrupted', 45_000);
    // Long enough for the host to drop the chat from its list of chats with work (it
    // trims every 30 s), as a chat left interrupted overnight is.
    await sleep(35_000);
    await st.killHost();
    await st.startHost();
    await sleep(4_000);
    await waitStatus(s, chat, 'interrupted', 45_000);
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
