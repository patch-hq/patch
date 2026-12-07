// A turn cut off mid-way is carried on from what the provider's own records say
// (spec/12 § Continue), never from a guess: a message the provider took is not
// sent again, and one it never took is sent once.
import { expect } from 'vitest';
import { check, TODOIST } from './checklist.js';
import { messages, userCount, until, waitStatus, sendAndSettle } from './harness.js';

const CUT = '[cut-mid] question for the provider';

check(
  'CUT1',
  'the provider exits cleanly mid-turn after taking the message: one user bubble, one Continue, the original is not sent again',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warmup', 'L0');
    const before = st.received().length;
    s.send(chat, CUT, 'L1');
    await until('the retried turn to be answered', 90_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: Continue'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    const page = await s.history(chat);
    const received = st
      .received()
      .slice(before)
      .map((r) => r.text);
    c.note('record', messages(page.entries));
    c.note('provider received', received);
    c.note(
      'user messages in the event history',
      page.entries
        .filter((e) => e['type'] === 'chat.message' && e['role'] === 'user')
        .map((e) => e['content']),
    );
    expect(userCount(page.entries, CUT), 'the original is one bubble').toBe(1);
    expect(userCount(page.entries, 'Continue'), 'one visible Continue').toBe(1);
    expect(received, 'the provider got the original once, then the Continue').toEqual([
      CUT,
      'Continue',
    ]);
  },
);

check(
  'CUT2',
  'the provider dies before it takes the message: the original is sent once more, still one user bubble, no Continue',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warmup', 'L0');
    const before = st.received().length;
    st.dieBeforeAck(1);
    s.send(chat, 'hello', 'L1');
    await until('the retried turn to be answered', 90_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: hello'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st
        .received()
        .slice(before)
        .map((r) => r.text),
    );
    expect(userCount(page.entries, 'hello'), 'one bubble').toBe(1);
    expect(userCount(page.entries, 'Continue'), 'nothing to continue').toBe(0);
  },
);
