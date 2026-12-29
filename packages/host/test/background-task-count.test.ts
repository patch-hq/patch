// spec/02 § Running work + spec/14 § Status badges — the host counts each chat's
// running watches and agents and puts the number on `chat.state`, and publishes
// the same work whole as `chat.running`.
//
// The sidebar holds every chat and the transcript of none, so it cannot derive
// this for itself: it read `activity: 'idle'` and drew the finished tick over a
// chat whose backgrounded build was still going.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatRunningEvent, ChatStateEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-bgcount-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-folder-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, sdk, events, folder };
}

function states(events: WireEvent[]): ChatStateEvent[] {
  return asServerSees(events).filter((e): e is ChatStateEvent => e.type === 'chat.state');
}

describe('chat.state carries the running patch_watch count', () => {
  it('reports 0 for a freshly spawned chat that has watched nothing', async () => {
    const { daemon, sdk, events, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'hello', sessionId: 'sess-A' },
      { type: 'result', sessionId: 'sess-A' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'hi' });
    await new Promise((r) => setTimeout(r, 30));
    for (const s of states(events)) expect(s.backgroundTasks).toBe(0);
    expect(states(events).length).toBeGreaterThan(0);
  });

  it('goes to 1 the moment startWatch is called, before the turn settles', async () => {
    const { daemon, sdk, events, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'kicked it off', sessionId: 'sess-A' },
      { type: 'result', sessionId: 'sess-A' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'build it in the background' });
    events.length = 0;

    await daemon.watches
      .prepare('chat-1', {
        command: 'sleep 5',
        description: 'a slow build',
        timeoutSec: 600,
      })
      .run();
    const after = states(events).at(-1);
    expect(after?.backgroundTasks).toBe(1);

    daemon.watches.stop('chat-1', daemon.watches.list('chat-1')[0]!.taskId);
  });

  it('drops back to 0 the moment stopWatch actually kills something, without waiting for the poll', async () => {
    const { daemon, sdk, events, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'kicked it off', sessionId: 'sess-A' },
      { type: 'result', sessionId: 'sess-A' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'build it in the background' });
    const rec = await daemon.watches
      .prepare('chat-1', {
        command: 'sleep 5',
        description: 'a slow build',
        timeoutSec: 600,
      })
      .run();
    expect(daemon.watches.list('chat-1').find((r) => r.taskId === rec.taskId)?.status).toBe(
      'running',
    );

    events.length = 0;
    const stopped = daemon.watches.stop('chat-1', rec.taskId);
    expect(stopped).toBe(true);
    expect(states(events).at(-1)?.backgroundTasks).toBe(0);
  });

  it('stopping an already-ended task is a no-op and does not re-announce state', async () => {
    const { daemon, sdk, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'kicked it off', sessionId: 'sess-A' },
      { type: 'result', sessionId: 'sess-A' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'build it in the background' });
    const rec = await daemon.watches
      .prepare('chat-1', {
        command: 'sleep 5',
        description: 'a slow build',
        timeoutSec: 600,
      })
      .run();
    daemon.watches.stop('chat-1', rec.taskId);
    expect(daemon.watches.stop('chat-1', rec.taskId)).toBe(false);
  });

  it('counts each chat independently', async () => {
    const { daemon, sdk, events, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'kicked it off', sessionId: 'sess-A' },
      { type: 'result', sessionId: 'sess-A' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'build A' });
    sdk.enqueue([
      { type: 'assistant', content: 'kicked it off', sessionId: 'sess-B' },
      { type: 'result', sessionId: 'sess-B' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'build B' });

    await daemon.watches
      .prepare('chat-1', { command: 'sleep 5', description: 'a', timeoutSec: 600 })
      .run();
    await daemon.watches
      .prepare('chat-2', { command: 'sleep 5', description: 'b1', timeoutSec: 600 })
      .run();
    await daemon.watches
      .prepare('chat-2', { command: 'sleep 5', description: 'b2', timeoutSec: 600 })
      .run();

    const chat1State = [...states(events)].reverse().find((s) => s.chatId === 'chat-1');
    const chat2State = [...states(events)].reverse().find((s) => s.chatId === 'chat-2');
    expect(chat1State?.backgroundTasks).toBe(1);
    expect(chat2State?.backgroundTasks).toBe(2);

    for (const rec of daemon.watches.list('chat-1')) daemon.watches.stop('chat-1', rec.taskId);
    for (const rec of daemon.watches.list('chat-2')) daemon.watches.stop('chat-2', rec.taskId);
  });

  it('publishes the watch whole in chat.running, and shows it stopped once stopped by item id', async () => {
    const { daemon, sdk, events, folder } = setup();
    sdk.enqueue([
      { type: 'assistant', content: 'kicked it off', sessionId: 'sess-A' },
      { type: 'result', sessionId: 'sess-A' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'build it in the background' });
    const lastList = () =>
      events
        .filter((e): e is ChatRunningEvent => e.type === 'chat.running' && e.chatId === 'chat-1')
        .at(-1);

    const rec = await daemon.watches
      .prepare('chat-1', {
        command: 'sleep 5',
        description: 'a slow build',
        timeoutSec: 600,
      })
      .run();
    expect(lastList()?.items).toEqual([
      expect.objectContaining({
        kind: 'watch',
        id: rec.taskId,
        label: 'a slow build',
        status: 'running',
        canStop: true,
        command: 'sleep 5',
      }),
    ]);

    await daemon.running.stop('chat-1', rec.taskId);
    expect(lastList()?.items).toEqual([
      expect.objectContaining({ id: rec.taskId, status: 'stopped', canStop: false }),
    ]);
    expect(states(events).at(-1)?.backgroundTasks).toBe(0);
    await expect(daemon.running.stop('chat-1', rec.taskId)).rejects.toThrow(/nothing running/);
  });
});
