// Todoist 6j4P6rPqmXRVCXGj — Server restart breaks nothing (D20).
import { expect } from 'vitest';
import { check, TODOIST } from './checklist.js';
import { messages, userCount, until, sendAndSettle, sleep } from './harness.js';

check(
  'S1',
  'restart the server during a running turn: it carries on, the record has each entry once, no chat reads failed, the surface catches up',
  TODOIST.serverRestart,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    s.send(chat, '[hold:s1] long turn', 'L1');
    await until('the provider to be mid-turn', 30_000, () => st.received().length === 1);
    const providerPid = st.received()[0]!.pid;
    await st.killServer();
    await sleep(1_500);
    await st.startServer();
    await s.reconnect();
    s.follow(chat);
    await st.waitHostOnline(90_000);
    // Still mid-turn: the chat must read running, not idle, for as long as it is.
    await sleep(3_000);
    c.note('status while the turn is still held', s.status(chat));
    expect(s.status(chat)).toBe('running');
    st.release('s1');
    await until('the turn to finish and the surface to read idle', 60_000, async () => {
      await sleep(0);
      return (
        s.status(chat) === 'idle' &&
        s.frames('chat.message', chat).some((m) => m.role === 'assistant')
      );
    });
    const page = await s.history(chat);
    c.note('status run', s.statusRun(chat));
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => `${r.pid}:${r.text}`),
    );
    expect(s.statusRun(chat)).not.toContain('failed');
    expect(s.statusRun(chat)).not.toContain('interrupted');
    expect(userCount(page.entries, '[hold:s1] long turn')).toBe(1);
    expect(messages(page.entries).filter((m) => m.startsWith('assistant: reply:'))).toHaveLength(1);
    expect(st.received()).toHaveLength(1);
    expect(st.received()[0]!.pid).toBe(providerPid);
  },
);

check(
  'S2',
  'restart the server while a message is being sent: it is recorded once and answered once',
  TODOIST.serverRestart,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warm up', 'L0');
    s.send(chat, 'sent as the server dies', 'L1');
    await st.killServer(); // no waiting: the message may or may not have got through
    await st.startServer();
    await s.reconnect();
    s.follow(chat);
    const resent = s.resendPending(); // what a surface does with an input it has no echo for
    c.note('inputs the surface had to send again', resent);
    await st.waitHostOnline(90_000);
    await until(
      'the message to be answered',
      60_000,
      () =>
        s
          .frames('chat.message', chat)
          .some((m) => m.content === 'reply: sent as the server dies') ||
        (st.received().some((r) => r.text === 'sent as the server dies') &&
          s.status(chat) === 'idle'),
    );
    await sleep(3_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note('status run', s.statusRun(chat));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(s.statusRun(chat)).not.toContain('failed');
    expect(userCount(page.entries, 'sent as the server dies')).toBe(1);
    expect(
      messages(page.entries).filter((m) => m === 'assistant: reply: sent as the server dies'),
    ).toHaveLength(1);
    expect(st.received().filter((r) => r.text === 'sent as the server dies')).toHaveLength(1);
  },
);
