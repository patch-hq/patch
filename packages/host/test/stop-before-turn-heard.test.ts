// The agent begins a message before the host hears that it has. A stop or a send-now pressed in between ends that
// turn, and the turn says so once its start is heard (spec/02 § Turn control).

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { mockSession } from '../src/providers/claude/mock.js';
import type { ProviderSession, SessionEvent } from '../src/providers/session.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import type { StopActor } from '../src/turnControl.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

/** A session whose events, and the answers that follow them on the same pipe, reach the host only once `heard` resolves. */
function heardLate(inner: ProviderSession, heard: Promise<void>): ProviderSession {
  const after = async (asked: Promise<void>): Promise<void> => {
    await heard;
    await asked;
  };
  return {
    ...inner,
    onEvent(handler) {
      let open = false;
      const held: SessionEvent[] = [];
      void heard.then(() => {
        open = true;
        for (const event of held.splice(0)) handler(event);
      });
      inner.onEvent((event) => (open ? handler(event) : void held.push(event)));
    },
    interrupt: () => after(inner.interrupt()),
    stop: () => after(inner.stop()),
  };
}

async function setup() {
  const prompts: string[] = [];
  let hear!: () => void;
  const heard = new Promise<void>((resolve) => (hear = resolve));
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<SdkEnvelope> {
      prompts.push(opts.prompt);
      if (prompts.length === 1)
        await new Promise<void>((resolve) =>
          opts.abortController?.signal.addEventListener('abort', () => resolve()),
        );
      yield { type: 'assistant', content: 'done', sessionId: 'sess' };
      yield { type: 'result', sessionId: 'sess' };
    },
    openChatSession: (opts) => Promise.resolve(heardLate(mockSession(backend, opts), heard)),
  };
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-late-'))),
    sdkBackend: backend,
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
    sessionStopGraceMs: 300,
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-latef-')));
  const chatId = await daemon.spawner.spawn({ folder });
  const ofType = (type: string) =>
    events.filter((e) => e.type === type) as unknown as Array<Record<string, unknown>>;
  const sent = daemon.intake.sendInput({ chatId, message: 'first', localId: 'u1' });
  await vi.waitFor(() => expect(prompts).toEqual(['first']));
  return { daemon, chatId, sent, hear, ofType, events };
}

describe('a turn the agent had begun, ended before the host heard it start', () => {
  it.each<[StopActor, object]>([
    ['user', { cause: 'stopped', stoppedBy: 'user' }],
    ['other', { cause: 'stopped', stoppedBy: 'other' }],
  ])('is recorded as stopped by %s, once', async (by, end) => {
    const { daemon, chatId, sent, hear, ofType } = await setup();
    const stopped = daemon.stopChat(chatId, by);
    hear();
    await Promise.all([sent, stopped]);
    expect(daemon.turnControl.lastEnd(chatId)).toMatchObject(end);
    expect(ofType('chat.turn_ended')).toMatchObject([{ outcome: 'stopped' }]);
    expect(ofType('chat.stopped')).toMatchObject([end]);
    expect(daemon.intake.pumping.has(chatId)).toBe(false);
  });

  it('starts no to-do and leaves the goal held', async () => {
    const { daemon, chatId, sent, hear } = await setup();
    const advance = vi.spyOn(daemon.todos, 'advance');
    const stopped = daemon.stopChat(chatId, 'user');
    hear();
    await Promise.all([sent, stopped]);
    expect(advance).not.toHaveBeenCalled();
    expect(daemon.turnControl.holdsGoal(chatId)).toBe(true);
    expect(daemon.turnControl.endedBy(chatId)).toBe('user');
  });

  it('is interrupted by a send-now, and the message sent runs to its end', async () => {
    const { daemon, chatId, sent, hear, ofType, events } = await setup();
    await daemon.intake.sendInput({ chatId, message: 'second', localId: 'u2' });
    const promoted = daemon.promoteInput(chatId, 'u2');
    hear();
    await Promise.all([sent, promoted]);
    await vi.waitFor(() => expect(ofType('chat.turn_ended')).toHaveLength(2));
    expect(ofType('chat.turn_ended').map((e) => e.outcome)).toEqual(['stopped', 'completed']);
    expect(ofType('chat.stopped')).toMatchObject([{ cause: 'interrupted' }]);
    const at = (type: string) => events.findIndex((e) => e.type === type);
    expect(at('chat.stopped')).toBeLessThan(at('chat.dequeued'));
    expect(daemon.turnControl.lastEnd(chatId)).toMatchObject({ cause: 'completed' });
  });
});

describe('a stop the agent never answers, of a turn never heard to start', () => {
  it('leaves the chat at rest with nothing owed', async () => {
    const { daemon, chatId, sent, ofType } = await setup();
    await daemon.stopChat(chatId, 'user');
    await sent;
    expect(ofType('chat.stopped')).toMatchObject([{ cause: 'stopped', stoppedBy: 'user' }]);
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
    expect(daemon.intake.pumping.has(chatId)).toBe(false);
  });
});

describe('a message sent while a stop is being answered', () => {
  it.each([
    ['had been heard to start', true],
    ['had not been heard to start', false],
  ])('runs as a turn of its own when the turn stopped %s', async (_, heardFirst) => {
    const { daemon, chatId, sent, hear, ofType } = await setup();
    if (heardFirst) {
      hear();
      await vi.waitFor(() => expect(daemon.turnControl.runOf(chatId)).toBeDefined());
    }
    const stopped = daemon.stopChat(chatId, 'user');
    // By then the agent has been asked to stop, and has not answered.
    await new Promise((resolve) => setImmediate(resolve));
    const later = daemon.intake.sendInput({ chatId, message: 'later', localId: 'u2' });
    hear();
    await Promise.all([sent, stopped, later]);
    await vi.waitFor(() =>
      expect(ofType('chat.turn_ended').map((e) => e.outcome)).toEqual(['stopped', 'completed']),
    );
  });
});
