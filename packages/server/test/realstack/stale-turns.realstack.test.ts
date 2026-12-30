// A turn start whose end was lost must not wedge the chat: the host owns the
// turn facts and states them whole when it reattaches, so stale turns written
// into the server's database are not read back (spec/12 § Chat status).
import { expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { openStore } from '../../src/store.js';
import { check, TODOIST } from './checklist.js';
import { messages, userCount, until, waitStatus, sendAndSettle, sleep } from './harness.js';

check(
  'H6',
  'a turn start whose end was lost, then a host restart: the chat leaves running within seconds and a queued message is delivered once',
  TODOIST.hostRestart,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat();
    await sendAndSettle(s, chat, 'warm up', 'L0');
    await st.killHost();
    await st.killServer();
    // Two turns that started and never ended are written into the server's database.
    const accounts = join(st.serverData, 'accounts');
    const store = await openStore({
      accountDir: join(accounts, readdirSync(accounts)[0]!),
      logger: pino({ level: 'silent' }),
    });
    const stale = ['stale-turn-b0', 'stale-turn-b1'];
    const since = Date.now();
    await store.records.append(
      stale.map(
        (turnId, i): WireEvent => ({
          type: 'chat.turn_started',
          chatId: chat,
          turnId,
          seq: -1,
          at: since + i,
          branchId: `${chat}-b${i}`,
        }),
      ),
    );
    await store.roster.patch(chat, {
      chatStatus: { state: 'running', turnId: stale[0]!, since },
      runningSince: since,
    });
    expect((await store.records.facts(chat)).openTurn, 'the stale turn is saved').toBeTruthy();
    expect((await store.roster.get(chat))?.chatStatus?.state).toBe('running');
    await store.close();
    c.note('stale turns written', stale);
    await st.startServer();
    await st.startHost();
    await s.reconnect();
    s.follow(chat);
    await waitStatus(s, chat, ['idle', 'failed'], 15_000);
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
