// A host that does not run the Manager may still carry a stale local
// `thread_manager` (from before the Manager moved). patch_send_to addressed
// to it must go to the host that runs the Manager, never to that stale copy
// (spec/06 § Where special threads run); peek and history read the server's
// record, never the local copy.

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
import { createMockSdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const KEY = 'local-secret';
const auth = { authorization: `Bearer ${KEY}` };

async function setup(runsManager: boolean) {
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-mgr-'))),
    sdkBackend: createMockSdkBackend(),
    accountService: fakeAccountService(),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
  });
  // The stale local copy: present and answering.
  const localState = { chatId: 'thread_manager', lastMessages: [], activity: 'idle' };
  vi.spyOn(daemon.chatState, 'get').mockReturnValue(localState as never);
  vi.spyOn(daemon.chatState, 'resolve').mockReturnValue(localState as never);
  const submitInput = vi
    .spyOn(daemon.admission, 'submitInput')
    .mockResolvedValue(undefined as never);
  const readHistory = vi.spyOn(daemon, 'readHistory').mockReturnValue({ events: [] } as never);
  const sendToRemoteChat = vi.fn(async () => {});
  const peekFromServer = vi.fn(async () => ({ chat_state: {}, events: [], truncated: false }));
  const historyFromServer = vi.fn(async () => ({ events: [] }));
  const app = await buildControl(
    testControlDeps({
      localKey: KEY,
      daemon,
      jobs: new MemoryJobsStore({ now: () => 1_700_000_000_000 }),
      runsManager: () => runsManager,
      sendToRemoteChat,
      peekFromServer: peekFromServer as never,
      historyFromServer: historyFromServer as never,
    }),
  );
  return { app, submitInput, readHistory, sendToRemoteChat, peekFromServer, historyFromServer };
}

describe('thread_manager addressed from a host that does not run the Manager', () => {
  it('send_to relays and never touches the local copy', async () => {
    const s = await setup(false);
    const res = await s.app.inject({
      method: 'POST',
      url: '/internal/send-to',
      headers: { ...auth, 'content-type': 'application/json' },
      payload: { chatId: 'thread_manager', message: 'hi', callerChatId: 'c1' },
    });
    expect(res.statusCode).toBe(200);
    expect(s.sendToRemoteChat).toHaveBeenCalledTimes(1);
    expect(s.submitInput).not.toHaveBeenCalled();
    await s.app.close();
  });

  it('peek reads the server', async () => {
    const s = await setup(false);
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
    const s = await setup(false);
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

  it('on the Manager host everything stays local', async () => {
    const s = await setup(true);
    const res = await s.app.inject({
      method: 'POST',
      url: '/internal/send-to',
      headers: { ...auth, 'content-type': 'application/json' },
      payload: { chatId: 'thread_manager', message: 'hi', callerChatId: 'c1' },
    });
    expect(res.statusCode).toBe(200);
    expect(s.submitInput).toHaveBeenCalledTimes(1);
    expect(s.sendToRemoteChat).not.toHaveBeenCalled();
    await s.app.close();
  });
});
