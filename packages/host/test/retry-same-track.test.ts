// Retry of a failed turn runs that turn again on the track it was on: the agent that took the message
// carries it on, one that never took it is sent it again. Neither makes a branch or a second user bubble.

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { CONTINUE_TEXT, type ChatMessageEvent, type WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { refused } from './support/refused.js';

/** The first run fails, after saying `before`; every later one answers. */
function failsFirst(prompts: string[], before: SdkEnvelope[]): SdkBackend {
  return withSessions({
    run: (o): AsyncGenerator<SdkEnvelope> => {
      prompts.push(o.prompt);
      const first = prompts.length === 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (first) {
          yield* before;
          throw refused('The provider refused this request');
        }
        yield { type: 'assistant', content: 'done', sessionId: 's1' };
        yield { type: 'result', sessionId: 's1' };
      }
      return gen();
    },
  });
}

async function failedTurn(before: SdkEnvelope[]) {
  const prompts: string[] = [];
  const events: WireEvent[] = [];
  const metaStore = createMetaStore(mkdtempSync(join(tmpdir(), 'patch-retry-')));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-retry-f-')));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: failsFirst(prompts, before),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
  });
  const chatId = await daemon.spawner.spawn({ folder });
  await daemon.intake.sendInput({ chatId, message: 'light the porch', localId: 'l1' });
  await new Promise((r) => setTimeout(r, 80));
  const userSeq = (
    events.find(
      (e) => e.type === 'chat.message' && (e as ChatMessageEvent).role === 'user',
    ) as ChatMessageEvent
  ).seq;
  const retry = async (): Promise<void> => {
    await daemon.intake.sendInput({
      chatId,
      message: 'light the porch',
      localId: 'r1',
      retryOfSeq: userSeq,
    });
    await new Promise((r) => setTimeout(r, 80));
  };
  const bubbles = (): ChatMessageEvent[] =>
    events.filter(
      (e): e is ChatMessageEvent =>
        e.type === 'chat.message' &&
        e.role === 'user' &&
        (e.retryOfSeq === undefined || e.content !== CONTINUE_TEXT) &&
        e.content === 'light the porch',
    );
  return { daemon, chatId, prompts, events, retry, bubbles, metaStore, userSeq };
}

describe('Retry of a failed turn', () => {
  it('continues a turn the provider took: one Continue, the original never sent again', async () => {
    const t = await failedTurn([{ type: 'assistant', content: 'half done', sessionId: 's1' }]);
    expect(t.daemon.chatState.get(t.chatId)?.activity).toBe('errored');
    await t.retry();
    expect(t.prompts).toEqual(['light the porch', CONTINUE_TEXT]);
    expect(t.bubbles()).toHaveLength(1);
    expect(t.metaStore.read(t.chatId)?.branches).toHaveLength(1);
    expect(t.daemon.chatState.get(t.chatId)?.activity).not.toBe('errored');
    t.daemon.shutdown();
  });

  it('sends a message the provider never took, folded onto the same bubble', async () => {
    const t = await failedTurn([]);
    expect(t.daemon.chatState.get(t.chatId)?.activity).toBe('errored');
    await t.retry();
    expect(t.prompts).toEqual(['light the porch', 'light the porch']);
    expect(t.bubbles().every((b) => b.seq === t.userSeq || b.retryOfSeq === t.userSeq)).toBe(true);
    expect(t.metaStore.read(t.chatId)?.branches).toHaveLength(1);
    expect(t.daemon.chatState.get(t.chatId)?.activity).not.toBe('errored');
    t.daemon.shutdown();
  });

  it('Continue runs a turn refused in a chat that already has a session', async () => {
    const prompts: string[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-carry-'))),
      sdkBackend: withSessions({
        run: (o): AsyncGenerator<SdkEnvelope> => {
          prompts.push(o.prompt);
          const go = prompts.length;
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            if (go === 2) throw refused('The provider refused this request');
            yield { type: 'assistant', content: 'done', sessionId: 's1' };
            yield { type: 'result', sessionId: 's1' };
          }
          return gen();
        },
      }),
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
      generateChatId: () => 'chat-1',
    });
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-carry-f-')));
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'l1' });
    await daemon.intake.sendInput({ chatId, message: 'two', localId: 'l2' });
    await vi.waitFor(() => expect(daemon.chatState.get(chatId)?.activity).toBe('errored'));
    void daemon.sessionTurns.carryOn(chatId);
    await vi.waitFor(() => expect(prompts).toEqual(['one', 'two', 'two']));
    await vi.waitFor(() => expect(daemon.sessionTurns.isWorking(chatId)).toBe(false));
    daemon.shutdown();
  });

  it('is accepted once it is written down, not when an account can run it', async () => {
    const t = await failedTurn([]);
    let free!: () => void;
    const limited = new Promise<void>((resolve) => (free = resolve));
    const { accountService } = t.daemon.opts;
    const resolveCredential = accountService.resolveCredential.bind(accountService);
    accountService.resolveCredential = async (...args) => {
      await limited;
      return resolveCredential(...args);
    };
    await t.daemon.admission.submitInput({
      chatId: t.chatId,
      message: 'light the porch',
      localId: 'r1',
      retryOfSeq: t.userSeq,
    });
    expect(t.prompts).toHaveLength(1);
    expect(t.events.filter((e) => e.type === 'chat.input_ack' && e.localId === 'r1')).toHaveLength(
      1,
    );
    free();
    await vi.waitFor(() => expect(t.prompts).toHaveLength(2));
    t.daemon.shutdown();
  });
});
