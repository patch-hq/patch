// A message handed to a busy agent waits in the host, and the host says so: surfaces show it as
// waiting until the agent begins it, and a person can cancel it until then (spec/04 § Message queueing).

import { whileWorkingNote } from '../src/chat/prompt.js';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const tick = (ms = 15): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup() {
  const gates: Array<() => void> = [];
  const prompts: string[] = [];
  const backend: SdkBackend = withSessions({
    async *run(opts): AsyncIterable<SdkEnvelope> {
      prompts.push(opts.prompt);
      await new Promise<void>((resolve, reject) => {
        gates.push(resolve);
        opts.abortController?.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      });
      yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
      yield { type: 'result', sessionId: 'sess' };
    },
  });
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-sqe-'))),
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sqef-')));
  const of = (type: string, localId: string) =>
    events.filter((e) => e.type === type && (e as { localId?: string }).localId === localId);
  return { daemon, events, folder, prompts, release: () => gates.shift()?.(), of };
}

describe('a message waiting behind the agent’s work', () => {
  it('is announced as queued, then as running once the agent begins it', async () => {
    const { daemon, folder, prompts, release, of } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    expect(of('chat.queued', 'L1')).toHaveLength(0);
    void daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await tick();
    expect(of('chat.queued', 'L2')).toMatchObject([{ message: 'two', delivery: { when: 'tool' } }]);

    release();
    await tick(60);
    expect(prompts).toEqual(['one', `${whileWorkingNote(null)}two`]);
    expect(of('chat.dequeued', 'L2')).toMatchObject([{ reason: 'running' }]);
    release();
  });

  it('is withdrawn by a cancel before the agent begins it, and the agent never sees it', async () => {
    const { daemon, folder, prompts, release, of } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await tick();

    await daemon.sessionTurns.unqueue(chatId, 'L2', 'srf-1');
    expect(of('chat.dequeued', 'L2')).toMatchObject([{ reason: 'cancelled' }]);
    release();
    await tick(60);
    expect(prompts).toEqual(['one']);
  });

  it('refuses a cancel once the agent has begun it, to the surface that asked', async () => {
    const { daemon, folder, release, of } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();

    await daemon.sessionTurns.unqueue(chatId, 'L1', 'srf-1');
    expect(of('chat.queue_refused', 'L1')).toMatchObject([
      { action: 'unqueue', reason: 'delivered', forSurfaceId: 'srf-1' },
    ]);
    release();
  });

  it('is withdrawn, and said to be, by a stop', async () => {
    const { daemon, folder, of } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await tick();

    await daemon.stopChat(chatId, 'user');
    expect(of('chat.dequeued', 'L2')).toMatchObject([{ reason: 'cancelled' }]);
  });
});
