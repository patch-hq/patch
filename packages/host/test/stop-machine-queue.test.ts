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
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const tick = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup() {
  const prompts: string[] = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      prompts.push(opts.prompt);
      yield { type: 'assistant', content: 'working', sessionId: 'sess' };
      // Holds the turn open until it is aborted.
      await new Promise<void>((resolve) => {
        opts.abortController?.signal.addEventListener('abort', () => resolve());
        if (opts.abortController?.signal.aborted) resolve();
      });
      if (opts.abortController?.signal.aborted) throw new Error('aborted');
      yield { type: 'result', sessionId: 'sess' };
    },
  };
  const home = mkdtempSync(join(tmpdir(), 'patch-stopq-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-stopqf-')));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, folder, events, prompts };
}

describe('user stop with messages behind the running turn', () => {
  it('withdraws what the agent has not begun, so nothing runs after it', async () => {
    const { daemon, folder, prompts } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const running = daemon.intake.sendInput({ chatId, message: 'first', localId: 'u1' });
    await vi.waitFor(() => expect(prompts).toEqual(['first']));
    void daemon.intake.sendInput({ chatId, message: 'second', localId: 'u2' });
    await tick();
    await daemon.stopChat(chatId, 'user');
    await running;
    await tick();
    expect(prompts).toEqual(['first']);
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
  });
});

describe('who stopped the turn', () => {
  async function stoppedBy(by: 'user' | 'other' | 'message') {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    const running = daemon.intake.sendInput({ chatId, message: 'first', localId: 'u1' });
    await vi.waitFor(() => expect(daemon.chatState.get(chatId)?.activity).toBe('running'));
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
      checked: daemon.chatState.get(chatId)?.goalSet?.checkedTurnId !== null,
    };
  }

  it("the surface user's Stop is stopped by the user, and its goal is not checked", async () => {
    const { stopped, lastEnd, checked } = await stoppedBy('user');
    expect(stopped).toMatchObject({ cause: 'stopped', stoppedBy: 'user', reason: 'user-stop' });
    expect(lastEnd).toMatchObject({ cause: 'stopped', stoppedBy: 'user' });
    expect(checked).toBe(false);
  });

  it('a stop by something else is stopped by other, and its goal is not checked', async () => {
    const { stopped, lastEnd, checked } = await stoppedBy('other');
    expect(stopped).toMatchObject({ cause: 'stopped', stoppedBy: 'other' });
    expect(lastEnd).toMatchObject({ cause: 'stopped', stoppedBy: 'other' });
    expect(checked).toBe(false);
  });

  it('a newer message is interrupted, with no stoppedBy, and its goal is not checked', async () => {
    const { stopped, lastEnd, checked } = await stoppedBy('message');
    expect(stopped).toMatchObject({ cause: 'interrupted', reason: 'interrupted' });
    expect(stopped).not.toHaveProperty('stoppedBy');
    expect(lastEnd).toMatchObject({ cause: 'interrupted' });
    expect(lastEnd).not.toHaveProperty('stoppedBy');
    expect(checked).toBe(false);
  });
});
