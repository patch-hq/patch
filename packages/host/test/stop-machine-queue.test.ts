// A user Stop ends the turn running; a message the user queued behind it still runs.
// (Dropping another agent's queued messages on a stop is the server's, tested there.)

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const tick = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup() {
  const prompts: string[] = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      prompts.push(opts.prompt);
      yield { type: 'result', sessionId: 'sess' };
      // Holds the turn open until it is aborted.
      await new Promise<void>((resolve) => {
        opts.abortController?.signal.addEventListener('abort', () => resolve());
        if (opts.abortController?.signal.aborted) resolve();
      });
      if (opts.abortController?.signal.aborted) throw new Error('aborted');
      yield { type: 'assistant', content: 'done', sessionId: 'sess' };
    },
  };
  const home = mkdtempSync(join(tmpdir(), 'patch-stopq-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-stopqf-')));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend,
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, folder, events, prompts };
}

describe('user stop with turns queued behind it', () => {
  it('keeps a message the user queued themselves', async () => {
    const { daemon, folder, prompts, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const running = daemon.pump.sendInput({ chatId, message: 'first', localId: 'u1' });
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 });
    void daemon.pump.sendInput({ chatId, message: 'second', localId: 'u2' });
    // The busy host hands 'second' back to the server's queue; stop only once it is there.
    await vi.waitFor(
      () =>
        expect(events.some((e) => e.type === 'host.queue_input' && e.event.localId === 'u2')).toBe(
          true,
        ),
      { timeout: 10_000 },
    );
    await daemon.sideTurns.stopAll(chatId, 'user');
    // The user's own queued turn went on to run after the first was stopped.
    await vi.waitFor(() => expect(prompts).toHaveLength(2), { timeout: 10_000 });
    await daemon.sideTurns.stopAll(chatId, 'user');
    await running;
  });
});

describe('who stopped the turn', () => {
  async function stoppedBy(by: 'user' | 'other' | 'message') {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    const running = daemon.pump.sendInput({ chatId, message: 'first', localId: 'u1' });
    await tick();
    await daemon.goals.setProse(chatId, 'finish the job');
    await daemon.stopChat(chatId, by);
    await running;
    const stopped = events.find((e) => e.type === 'chat.stopped') as
      | { cause?: string; stoppedBy?: string; reason: string }
      | undefined;
    const facts = events
      .filter((e) => e.type === 'host.chat_facts')
      .flatMap((e) => (e as { chats: Array<{ chatId: string; lastEnd?: unknown }> }).chats)
      .filter((c) => c.chatId === chatId)
      .at(-1);
    return {
      stopped,
      lastEnd: facts?.lastEnd as Record<string, unknown> | null | undefined,
      goalHeld: daemon.stateEvent.build(chatId)?.goalSet?.phase === 'paused',
    };
  }

  it("the surface user's Stop is stopped by the user and holds the goal", async () => {
    const { stopped, lastEnd, goalHeld } = await stoppedBy('user');
    expect(stopped).toMatchObject({ cause: 'stopped', stoppedBy: 'user', reason: 'user-stop' });
    expect(lastEnd).toMatchObject({ cause: 'stopped', stoppedBy: 'user' });
    expect(goalHeld).toBe(true);
  });

  it('a stop by something else is stopped by other and leaves the goal live', async () => {
    const { stopped, lastEnd, goalHeld } = await stoppedBy('other');
    expect(stopped).toMatchObject({ cause: 'stopped', stoppedBy: 'other' });
    expect(lastEnd).toMatchObject({ cause: 'stopped', stoppedBy: 'other' });
    expect(goalHeld).toBe(false);
  });

  it('a newer message is interrupted, with no stoppedBy, and leaves the goal live', async () => {
    const { stopped, lastEnd, goalHeld } = await stoppedBy('message');
    expect(stopped).toMatchObject({ cause: 'interrupted', reason: 'interrupted' });
    expect(stopped).not.toHaveProperty('stoppedBy');
    expect(lastEnd).toMatchObject({ cause: 'interrupted' });
    expect(lastEnd).not.toHaveProperty('stoppedBy');
    expect(goalHeld).toBe(false);
  });
});
