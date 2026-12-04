// Todoist 6j4P6rRGQ4Gq3Wjj — Messages to an offline host are held (D21).
import { expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { check, TODOIST, type Ctx } from './checklist.js';
import {
  mentioning,
  messages,
  userCount,
  until,
  waitStatus,
  sendAndSettle,
  sleep,
} from './harness.js';

async function heldMessageDeliveredOnce(c: Ctx): Promise<void> {
  const { st } = c;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'warm up', 'L0');
  await st.killHost();
  await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
  s.send(chat, 'sent while the host is off', 'L1');
  await waitStatus(s, chat, 'queued_offline', 15_000);
  c.note('status while away', s.status(chat));
  await st.startHost();
  await until('the held message to be answered', 60_000, () =>
    s.frames('chat.message', chat).some((m) => m.content === 'reply: sent while the host is off'),
  );
  await waitStatus(s, chat, 'idle', 30_000);
  await sleep(2_000);
  const page = await s.history(chat);
  c.note('status run', s.statusRun(chat));
  c.note('record', messages(page.entries));
  c.note(
    'provider received',
    st.received().map((r) => r.text),
  );
  expect(userCount(page.entries, 'sent while the host is off')).toBe(1);
  expect(st.received().filter((r) => r.text === 'sent while the host is off')).toHaveLength(1);
  // A turn that finished before the kill, and one that was only handed over, are not cut off.
  expect(mentioning(page.entries, /interrupted/i), 'no false "interrupted" line').toEqual([]);
  expect(s.status(chat)).toBe('idle');
}

check(
  'M1',
  'host off, send: the chat reads queued; host back: delivered once and answered',
  TODOIST.held,
  heldMessageDeliveredOnce,
);

// The same, ten times over: a race that shows in three runs of ten is not a pass.
for (let i = 1; i <= 10; i++) {
  check(`M1x${i}`, `M1 repeat ${i} of 10`, TODOIST.held, heldMessageDeliveredOnce);
}

check('M2', 'a held message that expires shows why', TODOIST.held, async (c) => {
  const { st } = c;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'warm up', 'L0');
  await st.killHost();
  await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
  s.send(chat, 'this will never be picked up', 'L1');
  await waitStatus(s, chat, 'queued_offline', 15_000);
  // Seven days pass while the server is down.
  await st.killServer();
  const file = st.heldInputFile();
  expect(file, 'the server wrote the held message to disk').toBeDefined();
  const held = readFileSync(file!, 'utf8');
  c.note('held file before ageing', held.slice(0, 400));
  const aged = held.replace(/"queuedAt":\d+/g, `"queuedAt":${Date.now() - 8 * 24 * 3600_000}`);
  writeFileSync(file!, aged);
  c.note('held file after ageing', aged.slice(0, 400));
  await st.startServer();
  await s.reconnect();
  s.follow(chat);
  await waitStatus(s, chat, 'failed', 30_000);
  const info = s.frames('chat.state', chat).at(-1) as unknown as {
    chatStatus?: { reason?: string };
  };
  c.note('status', { state: s.status(chat), reason: info.chatStatus?.reason });
  const errs = s.frames('chat.error', chat).map((e) => `${e.error.code}: ${e.error.message}`);
  c.note('errors shown', errs);
  expect(errs.some((e) => e.startsWith('held_message_expired'))).toBe(true);
  expect(errs.join(' ')).toContain('this will never be picked up');
});

check(
  'M3',
  'a message held for a chat the sending surface never opened is delivered once and answered',
  TODOIST.held,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat('s1');
    await sendAndSettle(s, chat, 'warm up', 'L0');
    const other = await st.surface('s2'); // never followed, never loaded this chat
    await st.killHost();
    await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
    other.send(chat, 'from a surface that never opened it', 'L9');
    await waitStatus(s, chat, 'queued_offline', 15_000);
    await st.startHost();
    await until('the message to be answered', 60_000, () =>
      s
        .frames('chat.message', chat)
        .some((m) => m.content === 'reply: from a surface that never opened it'),
    );
    await sleep(2_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(userCount(page.entries, 'from a surface that never opened it')).toBe(1);
    expect(
      st.received().filter((r) => r.text === 'from a surface that never opened it'),
    ).toHaveLength(1);
  },
);

async function heldAcrossServerRestart(c: Ctx): Promise<void> {
  const { st } = c;
  const { s, chat } = await c.newChat();
  await sendAndSettle(s, chat, 'warm up', 'L0');
  await st.killHost();
  await waitStatus(s, chat, ['host_offline', 'host_restarting'], 30_000);
  s.send(chat, 'held across a server restart', 'L1');
  await waitStatus(s, chat, 'queued_offline', 15_000);
  await st.restartServerHard();
  await s.reconnect();
  s.follow(chat);
  // The host is still off: what the restored queue holds counts from the moment it is
  // restored, in what a surface that opens the list fresh reads as well as in its frames.
  const listed = async (): Promise<string | undefined> => {
    const r = await st.api<{ chats: Array<{ chatId: string; chatStatus?: { state?: string } }> }>(
      'GET',
      '/api/chats',
    );
    return r.body.chats.find((x) => x.chatId === chat)?.chatStatus?.state;
  };
  for (let i = 0; i < 5; i++) {
    expect(await listed(), `chat list read ${i} after the restart`).toBe('queued_offline');
    await sleep(300);
  }
  await waitStatus(s, chat, 'queued_offline', 15_000);
  await sleep(1_000);
  expect(s.status(chat), 'still queued for the offline host').toBe('queued_offline');
  await st.startHost();
  await until(
    'the held message to be answered',
    60_000,
    () =>
      s
        .frames('chat.message', chat)
        .some((m) => m.content === 'reply: held across a server restart') ||
      st.received().some((r) => r.text === 'held across a server restart'),
  );
  await waitStatus(s, chat, 'idle', 30_000);
  await sleep(2_000);
  const page = await s.history(chat);
  c.note('status run', s.statusRun(chat));
  c.note('record', messages(page.entries));
  c.note(
    'provider received',
    st.received().map((r) => r.text),
  );
  expect(userCount(page.entries, 'held across a server restart')).toBe(1);
  expect(st.received().filter((r) => r.text === 'held across a server restart')).toHaveLength(1);
  expect(mentioning(page.entries, /interrupted/i), 'no false "interrupted" line').toEqual([]);
}

check(
  'M4',
  'server restart while a message is held: it stays queued, then is delivered once',
  TODOIST.held,
  heldAcrossServerRestart,
);

for (let i = 1; i <= 10; i++) {
  check(`M4x${i}`, `M4 repeat ${i} of 10`, TODOIST.held, heldAcrossServerRestart);
}
