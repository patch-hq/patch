// A user Stop ends the turn running; a message the user queued behind it still runs.
// (Dropping another agent's queued messages on a stop is the server's, tested there.)

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';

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
    oauthAccessToken: 'fake-token',
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, folder, events, prompts };
}

describe('user stop with turns queued behind it', () => {
  it('keeps a message the user queued themselves', async () => {
    const { daemon, folder, prompts } = setup();
    const chatId = await daemon.spawnChat({ folder });
    await tick();
    const running = daemon.sendInput({ chatId, message: 'first', localId: 'u1' });
    await tick();
    void daemon.sendInput({ chatId, message: 'second', localId: 'u2' });
    await tick();
    await daemon.stopAllBranches(chatId, 'user');
    await tick();
    // The user's own queued turn went on to run after the first was stopped.
    expect(prompts).toHaveLength(2);
    await daemon.stopAllBranches(chatId, 'user');
    await running;
  });
});

describe('who stopped the turn', () => {
  async function stoppedBy(by: 'user' | 'other' | 'message') {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawnChat({ folder });
    await tick();
    const running = daemon.sendInput({ chatId, message: 'first', localId: 'u1' });
    await tick();
    await daemon.setGoal(chatId, 'finish the job');
    await daemon.stopChat(chatId, by);
    await running;
    const stopped = events.find((e) => e.type === 'chat.stopped') as
      | { cause?: string; reason: string }
      | undefined;
    return { stopped, goalHeld: daemon.chatState.get(chatId)?.goalProgress?.pausedByStop === true };
  }

  it("the surface user's Stop is a stopped turn and holds the goal", async () => {
    const { stopped, goalHeld } = await stoppedBy('user');
    expect(stopped).toMatchObject({ cause: 'stopped', reason: 'user-stop' });
    expect(goalHeld).toBe(true);
  });

  it.each(['other', 'message'] as const)(
    'a stop by %s still ends the turn but is not a Stopped line, and leaves the goal live',
    async (by) => {
      const { stopped, goalHeld } = await stoppedBy(by);
      expect(stopped).toMatchObject({ cause: 'interrupted' });
      expect(goalHeld).toBe(false);
    },
  );
});
