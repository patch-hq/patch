// A turn that is owed after a stated limit, or whose session is lost (plan decisions 25, 34):
// no owed turn reads idle, and a turn that cannot continue says so and stops.
import { expect } from 'vitest';
import { check, TODOIST, type Ctx } from './checklist.js';
import { messages, userCount, until, waitStatus, sendAndSettle, sleep } from './harness.js';

check(
  'O1',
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
    await waitStatus(s, chat, 'failed', 60_000);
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
  'O2',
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
    expect(
      st.received().map((r) => r.text),
      'the provider took the original before the limit: it is continued, not sent again',
    ).toEqual(['warmup', 'hello', 'Continue']);
  },
);
