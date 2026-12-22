// A host that does not run the Manager may still carry a stale local
// `thread_manager` (from before the Manager moved). Peek and history read the
// server's record, never the local copy (spec/06 § Where special threads run);
// the server routes a send to the host that runs the Manager
// (`server/test/chat-actions-relay.test.ts`).

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const KEY = 'local-secret';
const auth = { authorization: `Bearer ${KEY}` };

async function setup() {
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-mgr-'))),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
  });
  // The stale local copy: present and answering.
  const localState = { chatId: 'thread_manager', lastMessages: [], activity: 'idle' };
  vi.spyOn(daemon.chatState, 'get').mockReturnValue(localState as never);
  vi.spyOn(daemon.chatState, 'resolve').mockReturnValue(localState as never);
  const readHistory = vi.spyOn(daemon, 'readHistory').mockReturnValue({ events: [] } as never);
  const peekFromServer = vi.fn(async () => ({ chat_state: {}, events: [], truncated: false }));
  const historyFromServer = vi.fn(async () => ({ events: [] }));
  const app = await buildControl(
    testControlDeps({
      localKey: KEY,
      daemon,
      jobs: new MemoryJobsStore({ now: () => 1_700_000_000_000 }),
      peekFromServer: peekFromServer as never,
      historyFromServer: historyFromServer as never,
    }),
  );
  return { app, readHistory, peekFromServer, historyFromServer };
}

describe('thread_manager read from a host that does not run the Manager', () => {
  it('peek reads the server', async () => {
    const s = await setup();
    const res = await s.app.inject({
      method: 'GET',
      url: '/internal/peek/thread_manager?callerChatId=c1',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(s.peekFromServer).toHaveBeenCalledTimes(1);
    await s.app.close();
  });

  it('history reads the server and never the local copy', async () => {
    const s = await setup();
    const res = await s.app.inject({
      method: 'GET',
      url: '/internal/history/thread_manager?callerChatId=c1',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(s.historyFromServer).toHaveBeenCalledTimes(1);
    expect(s.readHistory).not.toHaveBeenCalled();
    await s.app.close();
  });
});
