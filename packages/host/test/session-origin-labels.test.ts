// What the agent reads tells it who sent a message (spec/04 § Messages not from the person): a message
// the person did not write is introduced as automatic, with where it came from, whether the agent is
// working or idle; a person's is introduced only when it lands mid-work. The source's own tag stays.

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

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

import { WAKE_PREFIX } from '../src/wake.js';
import { WATCH_PREFIX } from '../src/watch.js';
import { withSessions } from './support/sessions.js';

describe('what the agent is told about a message that reaches it while it works', () => {
  it('says whether a person or Patch sent it, keeping the source\u2019s own tag', async () => {
    const { daemon, folder, prompts, release } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.intake.sendInput({
      chatId,
      message: `${WAKE_PREFIX} check in`,
      localId: 'L2',
      origin: 'machine',
      started: { type: 'trigger', source: 'wake', detail: 'check in' },
    });
    void daemon.intake.sendInput({
      chatId,
      message: `${WATCH_PREFIX} build finished`,
      localId: 'L3',
      origin: 'machine',
      started: { type: 'trigger', source: 'watch', detail: 'build finished' },
    });
    void daemon.intake.sendInput({ chatId, message: 'and one more thing', localId: 'L4' });
    await tick();
    release();
    await vi.waitFor(() => expect(prompts).toHaveLength(2));
    release();
    await vi.waitFor(() => expect(prompts).toHaveLength(3));
    release();
    await vi.waitFor(() => expect(prompts).toHaveLength(4));
    expect(prompts).toEqual([
      'one',
      `An automatic message (Scheduled wake) arrived while you were working:\n\n${WAKE_PREFIX} check in`,
      `An automatic message (Watch update) arrived while you were working:\n\n${WATCH_PREFIX} build finished`,
      'The user sent a message while you were working:\n\nand one more thing',
    ]);
  });

  it('labels an automatic message that finds the agent idle, and adds nothing to a person\u2019s', async () => {
    const { daemon, folder, prompts, release } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({
      chatId,
      message: `${WAKE_PREFIX} check in`,
      localId: 'L1',
      origin: 'machine',
      started: { type: 'trigger', source: 'wake', detail: 'check in' },
    });
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    release();
    await tick();
    void daemon.intake.sendInput({ chatId, message: 'thanks', localId: 'L2' });
    await vi.waitFor(() => expect(prompts).toHaveLength(2));
    release();
    expect(prompts).toEqual([
      `An automatic message (Scheduled wake):\n\n${WAKE_PREFIX} check in`,
      'thanks',
    ]);
  });
});
