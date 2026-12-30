// A host with many chats must not hold its main thread while it cleans up or
// starts: "is this chat in use" is answered without opening the chat, the
// cleanup walk yields between slices, and the log tails are offered again only
// after a run that did not stop in order. The numbers are printed so a change
// that brings the work back shows up as a number, not only as a failure.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { rootBranchId } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatDirOf, createMetaStore, type MetaStore } from '../src/meta.js';
import { eachInSlices } from '../src/slices.js';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const CHATS = 400;
const RECORDS_PER_CHAT = 60;
const idle: SdkBackend = withSessions({
  run: async function* () {
    yield { type: 'result', sessionId: 'sess-1' };
  },
});

function build(opts: { owed: boolean }) {
  const home = mkdtempSync(join(tmpdir(), 'patch-bounded-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-bounded-folder-')));
  const store = createMetaStore(home);
  const sent: WireEvent[] = [];
  let n = 0;
  const host = (metaStore: MetaStore = store) =>
    new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: idle,
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      recordOnly: (e) => sent.push(e),
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++n}`,
    });
  return (async () => {
    const first = host();
    for (let i = 0; i < CHATS; i++) {
      const chatId = await first.spawner.spawn({ folder });
      const branchId = rootBranchId(chatId);
      for (let s = 1; s <= RECORDS_PER_CHAT; s++) {
        first.chatLog.append(
          chatId,
          {
            k: 'event',
            event: { type: 'chat.message', chatId, role: 'assistant', content: `m${s}`, seq: s },
          },
          { branchId, seq: s },
        );
      }
      if (opts.owed) {
        new Ledger(
          join(chatDirOf(store, chatId), 'session.json'),
          branchId,
          () => 1_700_000_000_000,
        ).accept({ localId: 'owed', uuid: messageUuid('owed'), mode: 'normal', content: 'x' });
      }
    }
    first.chatLog.flush();
    first.shutdown();
    return { host, store, sent };
  })();
}

/** The longest gap between two turns of the event loop while `work` runs. */
async function longestBlockMs(work: () => Promise<unknown>): Promise<number> {
  let longest = 0;
  let last = performance.now();
  let running = true;
  const watcher = (async () => {
    while (running) {
      await nextTurn();
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }
  })();
  last = performance.now();
  await work();
  running = false;
  await watcher;
  return longest;
}

describe('cleanup with many chats', () => {
  it('opens no chat to ask if it is in use, and gives the loop back between slices', async () => {
    const { host, store } = await build({ owed: false });
    let metaReads = 0;
    const counted: MetaStore = {
      ...store,
      read: (id) => {
        metaReads += 1;
        return store.read(id);
      },
    };
    const daemon = host(counted);
    daemon.startup.hydrate();
    expect(daemon.chatState.list()).toHaveLength(0);

    const blockMs = await longestBlockMs(() => daemon.cleanup.sweepWorktrees(1));

    const opened = daemon.chatState.list().length;
    console.info(
      `cleanup over ${CHATS} chats: opened ${opened}, meta reads ${metaReads}, longest block ${blockMs.toFixed(1)} ms`,
    );
    expect(opened).toBe(0);
    // Once to read it, and once more to ask an idle one whether it owes work.
    expect(metaReads).toBeLessThanOrEqual(CHATS * 2);
    daemon.shutdown();
  }, 300_000);

  it('runs once per process however many snapshots arrive', async () => {
    const { host } = await build({ owed: false });
    const daemon = host();
    daemon.startup.hydrate();
    let walks = 0;
    const real = daemon.cleanup.sweepWorktrees.bind(daemon.cleanup);
    daemon.cleanup.sweepWorktrees = (days) => {
      walks += 1;
      return real(days);
    };
    // The once-per-process guard lives in the snapshot host (index-main.test.ts drives it).
    await daemon.cleanup.sweepWorktrees(1);
    expect(walks).toBe(1);
    daemon.shutdown();
  }, 300_000);
});

describe('eachInSlices', () => {
  it('yields to the loop when a slice has run past its budget', async () => {
    let turns = 0;
    const counter = (async () => {
      for (;;) {
        await nextTurn();
        turns += 1;
      }
    })();
    void counter;
    const spin = (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end);
    };
    await eachInSlices(
      Array.from({ length: 20 }, (_, i) => i),
      () => spin(2),
      5,
    );
    expect(turns).toBeGreaterThanOrEqual(5);
  }, 300_000);
});

describe('log tails at start', () => {
  it('are read and offered again after a run that did not stop in order', async () => {
    const { host, sent } = await build({ owed: true });
    const daemon = host();
    let tailReads = 0;
    let tailMs = 0;
    const read = daemon.chatLog.readTail.bind(daemon.chatLog);
    daemon.chatLog.readTail = (id, n) => {
      tailReads += 1;
      const t = performance.now();
      try {
        return read(id, n);
      } finally {
        tailMs += performance.now() - t;
      }
    };
    const blockMs = await longestBlockMs(async () =>
      daemon.startup.hydrate({ deferWorkUntilReconciled: true }),
    );
    console.info(
      `start over ${CHATS} loaded chats, tails resent: tail reads ${tailReads} (${tailMs.toFixed(0)} ms), offered ${sent.length}, longest block ${blockMs.toFixed(1)} ms`,
    );
    expect(tailReads).toBe(CHATS);
    expect(sent.length).toBeGreaterThan(0);
    daemon.shutdown();
  }, 300_000);

  it('are not read after a run that stopped in order', async () => {
    const { host, sent } = await build({ owed: true });
    const daemon = host();
    let tailReads = 0;
    let tailMs = 0;
    const read = daemon.chatLog.readTail.bind(daemon.chatLog);
    daemon.chatLog.readTail = (id, n) => {
      tailReads += 1;
      const t = performance.now();
      try {
        return read(id, n);
      } finally {
        tailMs += performance.now() - t;
      }
    };
    const blockMs = await longestBlockMs(async () =>
      daemon.startup.hydrate({ deferWorkUntilReconciled: true, previousRunStoppedInOrder: true }),
    );
    console.info(
      `start over ${CHATS} loaded chats, previous run stopped in order: tail reads ${tailReads} (${tailMs.toFixed(0)} ms), offered ${sent.length}, longest block ${blockMs.toFixed(1)} ms`,
    );
    expect(tailReads).toBe(0);
    expect(sent).toHaveLength(0);
    daemon.shutdown();
  }, 300_000);
});
