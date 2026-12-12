// Messages queued behind a turn that hits a usage limit are not lost, and run
// by themselves, in the order they were typed, once the limit lifts. The server's
// queue holds them (the host's test stand-in plays it here): the host owes only
// the turn the limit stopped.
//
// Reported 12 Oct 2026: the subscription limit lifted and the model was usable
// again, but the queued messages never started — they had to be noticed and
// nudged by hand.

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { limitError } from './limitErrors.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const NOW = Date.UTC(2023, 10, 14, 12, 0, 0);
const LIMIT =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'raise it at claude.ai/settings/usage?from=cc_cli_limit_message · ' +
  'your weekly limit resets 9pm (Europe/London)';

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-queue-limit-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-queue-limit-f-')));
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const state = {
    limited: true,
    ran: [] as string[],
    release: undefined as (() => void) | undefined,
  };
  const gate = new Promise<void>((r) => (state.release = r));
  const sdkBackend: SdkBackend = withSessions({
    run: (input): AsyncGenerator<SdkEnvelope> => {
      const prompt = String((input as { prompt?: unknown }).prompt);
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (state.ran.length === 0 && state.limited) await gate;
        if (state.limited) throw limitError(LIMIT, { resetsAt: Date.UTC(2023, 10, 14, 21, 0, 0) });
        state.ran.push(prompt);
        yield { type: 'result', raw: {} };
      }
      return gen();
    },
  });
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend,
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      nextAfterExhausted: () => undefined,
    }),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-q',
  });
  daemon.parks.setLimitBehaviour('other_account');
  return { daemon, events, folder, metaStore, state };
}

describe('queue behind a usage limit', () => {
  it('keeps every queued message and runs them in order when the limit lifts', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { daemon, folder, metaStore, state } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const first = daemon.pump.sendInput({ chatId, message: 'one', localId: 'l1' });
      await daemon.pump.sendInput({ chatId, message: 'two', localId: 'l2' });
      await daemon.pump.sendInput({ chatId, message: 'three', localId: 'l3' });
      state.release?.();
      await first;
      await vi.advanceTimersByTimeAsync(0);

      // Limit hit: nothing ran, and the turn it stopped is still owed on disk.
      expect(state.ran).toEqual([]);
      const owed = [metaStore.read(chatId)?.pendingTurn?.message];
      expect(owed).toEqual(['one']);

      // The limit lifts and the stated reset time passes.
      state.limited = false;
      await vi.advanceTimersByTimeAsync(10 * 3600_000);
      await vi.advanceTimersByTimeAsync(200);

      const prompts = state.ran.map((p) => ['one', 'two', 'three'].find((m) => p.includes(m)));
      expect(prompts).toEqual(['one', 'two', 'three']);
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
  it('a message typed while parked waits behind the parked ones instead of replacing them', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { daemon, folder, metaStore, state } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const first = daemon.pump.sendInput({ chatId, message: 'one', localId: 'l1' });
      state.release?.();
      await first;
      await daemon.pump.sendInput({ chatId, message: 'two', localId: 'l2' });
      expect([metaStore.read(chatId)?.pendingTurn?.message]).toEqual(['one']);

      state.limited = false;
      await vi.advanceTimersByTimeAsync(10 * 3600_000);
      await vi.advanceTimersByTimeAsync(200);
      const prompts = state.ran.map((p) => ['one', 'two'].find((m) => p.includes(m)));
      expect(prompts).toEqual(['one', 'two']);
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
  it('a message typed while parked only queues: the known block is not retried', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { daemon, folder, metaStore, state } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      const first = daemon.pump.sendInput({ chatId, message: 'one', localId: 'l1' });
      state.release?.();
      await first;

      // Even if the limit has in fact lifted, the host does not know that: it
      // waits for the timer or the retry control rather than re-sending.
      state.limited = false;
      await daemon.pump.sendInput({ chatId, message: 'two', localId: 'l2' });
      await vi.advanceTimersByTimeAsync(0);
      expect(state.ran).toEqual([]);
      expect([metaStore.read(chatId)?.pendingTurn?.message]).toEqual(['one']);

      // The retry control (resume now) is how someone who knows better lifts it.
      expect(daemon.parks.resumeNow(chatId)).toBe(true);
      await vi.advanceTimersByTimeAsync(200);
      const prompts = state.ran.map((p) => ['one', 'two'].find((m) => p.includes(m)));
      expect(prompts).toEqual(['one', 'two']);
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
});
