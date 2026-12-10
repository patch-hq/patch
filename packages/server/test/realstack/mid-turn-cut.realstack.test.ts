// A turn the provider's process ended without a result is reported stopped, and nothing is
// sent again unless a person presses Continue (spec/12 § Continue).
import { expect } from 'vitest';
import { check, TODOIST } from './checklist.js';
import { messages, userCount, until, waitStatus, sendAndSettle } from './harness.js';

const CUT = '[cut-mid] question for the provider';

check(
  'CUT1',
  'the provider exits cleanly mid-turn after taking the message: the chat reads failed, nothing is sent again, and Continue sends one visible message',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warmup', 'L0');
    const before = st.received().length;
    s.send(chat, CUT, 'L1');
    await waitStatus(s, chat, 'failed', 90_000);
    expect(
      st
        .received()
        .slice(before)
        .map((r) => r.text),
      'the provider got the original once and nothing after it',
    ).toEqual([CUT]);
    s.pressContinue(chat);
    await until('the Continue to be answered', 90_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: Continue'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    expect(userCount(page.entries, CUT), 'the original is one bubble').toBe(1);
    expect(userCount(page.entries, 'Continue'), 'one visible Continue').toBe(1);
  },
);

check(
  'CUT2',
  'the provider dies before it takes the message: the chat reads failed, nothing is sent again, still one user bubble',
  TODOIST.interrupted,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warmup', 'L0');
    const before = st.received().length;
    st.dieBeforeAck(1);
    s.send(chat, 'hello', 'L1');
    await waitStatus(s, chat, 'failed', 90_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    expect(userCount(page.entries, 'hello'), 'one bubble').toBe(1);
    expect(st.received().length, 'nothing was sent again').toBe(before);
  },
);
