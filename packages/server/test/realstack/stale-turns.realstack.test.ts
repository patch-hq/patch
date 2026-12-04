// A turn start whose end was lost must not wedge the chat: the host owns the
// turn facts and states them whole when it reattaches, so stale turns written
// into the server's saved index are not read back (spec/12 § Chat status).
import { expect } from 'vitest';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { check, TODOIST } from './checklist.js';
import { messages, userCount, until, waitStatus, sendAndSettle, sleep } from './harness.js';

const find = (dir: string, name: string): string | undefined => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      const r = find(full, name);
      if (r) return r;
    } else if (e.name === name) return full;
  }
  return undefined;
};

check(
  'S1',
  'a turn start whose end was lost, then a host restart: the chat leaves running within seconds and a queued message is delivered once',
  TODOIST.hostRestart,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warm up', 'L0');
    await st.killHost();
    await st.killServer();
    // Two turns that started and never ended are written into the saved index.
    const index = find(st.serverData, 'chat-index.jsonl');
    expect(index && existsSync(index), 'the server saved its chat index').toBe(true);
    const lines = readFileSync(index!, 'utf8').split('\n').filter(Boolean);
    const last = lines
      .map((l) => JSON.parse(l) as { f?: [string, Record<string, unknown>] })
      .filter((e) => e.f?.[0] === chat)
      .at(-1);
    expect(last?.f, 'the chat has saved facts').toBeDefined();
    const stale = {
      ...last!.f![1],
      openTurns: ['stale-turn-b0', 'stale-turn-b1'],
      openTurnBranches: { 'stale-turn-b0': `${chat}-b0`, 'stale-turn-b1': `${chat}-b1` },
      lastEnd: null,
    };
    appendFileSync(index!, `${JSON.stringify({ f: [chat, stale] })}\n`);
    c.note('stale turns written', ['stale-turn-b0', 'stale-turn-b1']);
    await st.startServer();
    await st.startHost();
    await s.reconnect();
    s.follow(chat);
    await waitStatus(s, chat, ['idle', 'interrupted'], 15_000);
    c.note('status run', s.statusRun(chat));
    s.send(chat, 'after the lost end', 'L1');
    await until('the message to be answered', 45_000, () =>
      s.frames('chat.message', chat).some((m) => m.content === 'reply: after the lost end'),
    );
    await waitStatus(s, chat, 'idle', 30_000);
    await sleep(2_000);
    const page = await s.history(chat);
    c.note('record', messages(page.entries));
    c.note(
      'provider received',
      st.received().map((r) => r.text),
    );
    expect(userCount(page.entries, 'after the lost end')).toBe(1);
    expect(st.received().filter((r) => r.text === 'after the lost end')).toHaveLength(1);
  },
);
