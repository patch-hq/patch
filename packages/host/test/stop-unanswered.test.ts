// A stop the agent never answers ends its process. The turn it was on is over with it, and the chat is at rest
// (spec/04 § Stopping).

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { mockSession } from '../src/providers/claude/mock.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

async function setup() {
  const prompts: string[] = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<SdkEnvelope> {
      prompts.push(opts.prompt);
      yield { type: 'assistant', content: 'working', sessionId: 'sess' };
      if (prompts.length === 1) await new Promise<never>(() => undefined);
      yield { type: 'result', sessionId: 'sess' };
    },
    openChatSession: (opts) =>
      Promise.resolve({
        ...mockSession(backend, opts),
        stop: () => new Promise<never>(() => undefined),
      }),
  };
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-unanswered-'))),
    sdkBackend: backend,
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
    sessionStopGraceMs: 50,
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-unansweredf-')));
  const chatId = await daemon.spawner.spawn({ folder });
  const ofType = (type: string) =>
    events.filter((e) => e.type === type) as unknown as Array<Record<string, unknown>>;
  void daemon.intake.sendInput({ chatId, message: 'first', localId: 'u1' });
  await vi.waitFor(() => expect(daemon.turnControl.runOf(chatId)).toBeDefined());
  return { daemon, chatId, prompts, ofType };
}

describe('a stop the agent never answers', () => {
  it('leaves the chat at rest with nothing owed', async () => {
    const { daemon, chatId, ofType } = await setup();
    await daemon.stopChat(chatId, 'user');
    expect(ofType('chat.stopped')).toMatchObject([{ cause: 'stopped', stoppedBy: 'user' }]);
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
    expect(daemon.intake.pumping.has(chatId)).toBe(false);
  });

  it('does not run the stopped message again with the next one', async () => {
    const { daemon, chatId, prompts, ofType } = await setup();
    await daemon.stopChat(chatId, 'user');
    await daemon.intake.sendInput({ chatId, message: 'second', localId: 'u2' });
    expect(prompts).toEqual(['first', 'second']);
    expect(ofType('chat.turn_ended').map((e) => e.outcome)).toEqual(['stopped', 'completed']);
    expect(daemon.intake.pumping.has(chatId)).toBe(false);
  });

  it('runs a message sent while it waits for the answer', async () => {
    const { daemon, chatId, prompts, ofType } = await setup();
    const stopped = daemon.stopChat(chatId, 'user');
    await new Promise((resolve) => setImmediate(resolve));
    void daemon.intake.sendInput({ chatId, message: 'second', localId: 'u2' });
    await stopped;
    await vi.waitFor(() =>
      expect(ofType('chat.turn_ended').map((e) => e.outcome)).toEqual(['stopped', 'completed']),
    );
    expect(prompts).toEqual(['first', 'second']);
    await vi.waitFor(() => expect(daemon.intake.pumping.has(chatId)).toBe(false));
  });
});
