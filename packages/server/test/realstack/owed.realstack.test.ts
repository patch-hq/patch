// A turn that is owed after a transient error, a restart, or a lost session
// (plan decisions 8, 25, 34): every attempt is shown, no owed turn reads idle,
// and a turn that cannot continue says so and stops.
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

check(
  'O1',
  'two transient errors then success: each attempt is shown in the record, the message is recorded once',
  TODOIST.interrupted,
  async (c: Ctx) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    // The chat's first message also asks for a title; settle it before faulting.
    await sendAndSettle(s, chat, 'warmup', 'L0');
    st.failNextPrompts(2);
    s.send(chat, 'hello', 'L1');
    await until('the answer', 90_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: Continue'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    const page = await s.history(chat);
    expect(
      st.received().map((r) => r.text),
      'the provider took the message on the first attempt: each retry is a Continue',
    ).toEqual(['warmup', 'hello', 'Continue', 'Continue']);
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(userCount(page.entries, 'hello')).toBe(1);
    expect(
      mentioning(page.entries, /retrying/i),
      'one visible entry per retry attempt',
    ).toHaveLength(2);
  },
);

check(
  'O2',
  'a transient error then a host restart: the turn is still answered and never reads idle unanswered',
  TODOIST.interrupted,
  async (c: Ctx) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warmup', 'L0');
    const before = st.received().length;
    st.failNextPrompts(1);
    s.send(chat, 'hello', 'L1');
    await until(
      'the provider to fail the first attempt',
      30_000,
      () => st.received().length > before,
    );
    await st.killHost();
    await st.startHost();
    await until('the provider to be asked again', 90_000, () => st.received().length > before + 1);
    await until('the answer', 60_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: Continue'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note('status run', s.statusRun(chat));
    expect(userCount(page.entries, 'hello')).toBe(1);
    expect(s.statusRun(chat), 'owed work never reads failed').not.toContain('failed');
    expect(
      mentioning(page.entries, /retrying/i).length,
      'the attempt after the restart is shown',
    ).toBeGreaterThanOrEqual(1);
  },
);

check(
  'O3',
  'Continue on a session the provider no longer has: the chat says so at once and stops, nothing is re-sent',
  TODOIST.interrupted,
  async (c: Ctx) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'hello', 'L1');
    s.send(chat, '[hold:g] second', 'L2');
    await until('the provider to be mid-turn', 30_000, () =>
      st.received().some((r) => r.text.includes('second')),
    );
    await st.killTurnProcesses();
    await st.killHost();
    st.sessionGone(true);
    await st.startHost();
    await waitStatus(s, chat, 'interrupted', 60_000);
    const before = st.received().length;
    s.pressContinue(chat);
    await waitStatus(s, chat, ['failed', 'idle'], 20_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note('status run', s.statusRun(chat));
    expect(s.status(chat)).not.toBe('running');
    expect(st.received().length, 'nothing was re-sent').toBe(before);
    expect(userCount(page.entries, '[hold:g] second'), 'original once').toBe(1);
    expect(
      page.entries.filter((e) => e['type'] === 'chat.error'),
      'one error, not two',
    ).toHaveLength(1);
  },
);

check(
  'O4',
  'a stated limit, a host restart, then the limit lifts: the chat stays paused (never idle or failed) and the turn runs once',
  TODOIST.interrupted,
  async (c: Ctx) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warmup', 'L0');
    st.hitLimit(25);
    s.send(chat, 'hello', 'L1');
    await waitStatus(s, chat, 'paused', 60_000);
    await st.killHost();
    await st.startHost();
    await sleep(3_000);
    await waitStatus(s, chat, 'paused', 60_000);
    expect(
      st.received().filter((r) => r.text === 'hello'),
      'nothing is sent while the limit holds',
    ).toHaveLength(1);
    st.releaseLimit();
    await until('the answer', 90_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: Continue'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    const run = s.statusRun(chat);
    c.note('status run', run);
    const owed = run.slice(run.indexOf('paused'), run.lastIndexOf('running') + 1);
    expect(owed, 'never idle or failed while the turn is owed').not.toContain('idle');
    expect(owed).not.toContain('failed');
    expect(userCount(page.entries, 'hello')).toBe(1);
    expect(mentioning(page.entries, /retrying/i), 'one attempt line').toHaveLength(1);
    expect(
      st.received().map((r) => r.text),
      'the provider took the original before the limit: it is continued, not sent again',
    ).toEqual(['warmup', 'hello', 'Continue']);
  },
);
