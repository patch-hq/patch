// The retry policy (src/retryPolicy.ts), a class at a time, through a real chat: a network that is gone waits for
// an event and has no timer; a provider that errors waits longer each time and starts over once a turn goes
// through; a failure nothing named is tried three times in all and then fails naming the error.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { backoffMs } from '../src/retryPolicy.js';
import { lastFacts } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const OVERLOADED = () =>
  new TurnFailedError('Claude Code returned an error result: API Error: 529', undefined, true);
const BROKEN = () => new Error('the agent fell over in a way nobody named');

/** Runs fail with `next()` while it returns an error, then answer. */
function backend(prompts: string[], next: () => Error | undefined): SdkBackend {
  return withSessions({
    run: (o): AsyncGenerator<SdkEnvelope> => {
      prompts.push(o.prompt);
      const err = next();
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (err) throw err;
        yield { type: 'assistant', content: 'done', sessionId: 's1' };
        yield { type: 'result', sessionId: 's1' };
      }
      return gen();
    },
  });
}

function setup(next: () => Error | undefined, net = { up: true }, link = { up: false }) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-retry-f-')));
  const events: WireEvent[] = [];
  const prompts: string[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-retry-'))),
    sdkBackend: backend(prompts, next),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    providerReachable: async () => net.up,
    isLinkOnline: () => link.up,
  });
  return { daemon, events, prompts, folder, net, link };
}

const tick = (ms = 50) => vi.advanceTimersByTimeAsync(ms);
const errorsOn = (events: WireEvent[]) => events.filter((e) => e.type === 'chat.error');

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
afterEach(() => vi.useRealTimers());

describe('the backoff', () => {
  it('doubles from the first wait up to the cap', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => backoffMs('outage', n))).toEqual([
      5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000,
    ]);
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffMs('broken', n))).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });
});

describe('no network', () => {
  it('waits for an event, with no timer, and goes on when the event finds the provider back', async () => {
    let fail = true;
    const { daemon, events, prompts, folder, net } = setup(
      () => (fail ? OVERLOADED() : undefined),
      {
        up: false,
      },
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'l1' });
    await tick();
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(true);
    expect(lastFacts(events, chatId)).toMatchObject({ waitingForConnection: true, retrying: null });
    // Hours pass: nothing looks, nothing runs.
    await tick(6 * 60 * 60 * 1000);
    expect(prompts).toHaveLength(1);
    // The event arrives while the provider is still unreachable: still waiting.
    daemon.parks.lookForConnection();
    await tick();
    expect(prompts).toHaveLength(1);
    fail = false;
    net.up = true;
    daemon.parks.lookForConnection();
    await tick();
    expect(prompts).toHaveLength(2);
    expect(errorsOn(events)).toEqual([]);
    daemon.shutdown();
  });
});

describe('a provider that cannot be reached while the server link is up', () => {
  it('backs off, re-checks each time, says so, and carries on when it answers', async () => {
    let fail = true;
    const { daemon, events, prompts, folder, net } = setup(
      () => (fail ? new Error('API Error: getaddrinfo ENOTFOUND api.anthropic.com') : undefined),
      { up: false },
      { up: true },
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'l1' });
    await tick();
    expect(lastFacts(events, chatId)).toMatchObject({
      retrying: { cause: 'outage', unreachable: true, provider: 'Claude', attempt: 1 },
    });
    expect(lastFacts(events, chatId)?.waitingForConnection).toBeUndefined();
    await tick(5_100);
    expect(prompts).toHaveLength(2);
    expect(lastFacts(events, chatId)).toMatchObject({ retrying: { attempt: 2 } });
    await tick(10_100);
    expect(prompts).toHaveLength(3);
    // The provider answers: the next look carries on, with no other turn and no Continue.
    net.up = true;
    fail = false;
    prompts.length = 0;
    await tick(20_100);
    expect(prompts).toHaveLength(1);
    expect(lastFacts(events, chatId)?.retrying).toBeNull();
    expect(errorsOn(events)).toEqual([]);
    daemon.shutdown();
  });
});

describe('a provider that is erroring', () => {
  it('waits longer each time, says why and when, and starts over once a turn goes through', async () => {
    let failures = 3;
    const { daemon, events, prompts, folder } = setup(() =>
      failures-- > 0 ? OVERLOADED() : undefined,
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'l1' });
    await tick();
    expect(lastFacts(events, chatId)).toMatchObject({ retrying: { cause: 'outage', attempt: 1 } });
    await tick(4_000);
    expect(prompts).toHaveLength(1);
    await tick(1_100);
    expect(prompts).toHaveLength(2);
    expect(lastFacts(events, chatId)).toMatchObject({ retrying: { cause: 'outage', attempt: 2 } });
    await tick(9_000);
    expect(prompts).toHaveLength(2);
    await tick(1_100);
    expect(prompts).toHaveLength(3);
    expect(lastFacts(events, chatId)).toMatchObject({ retrying: { cause: 'outage', attempt: 3 } });
    await tick(20_100);
    expect(prompts).toHaveLength(4);
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(false);
    expect(lastFacts(events, chatId)?.retrying).toBeNull();
    expect(errorsOn(events)).toEqual([]);
    // A later outage starts from the first wait again.
    failures = 1;
    await daemon.pump.sendInput({ chatId, message: 'again', localId: 'l2' });
    await tick();
    expect(lastFacts(events, chatId)).toMatchObject({ retrying: { cause: 'outage', attempt: 1 } });
    daemon.shutdown();
  });
});

describe('just broken', () => {
  it('is tried three times in all, then fails naming the error', async () => {
    const { daemon, events, prompts, folder } = setup(BROKEN);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'l1' });
    await tick();
    expect(lastFacts(events, chatId)).toMatchObject({
      retrying: { cause: 'broken', attempt: 1, of: 3 },
    });
    expect(errorsOn(events)).toEqual([]);
    await tick(2_100);
    expect(prompts).toHaveLength(2);
    expect(lastFacts(events, chatId)).toMatchObject({ retrying: { cause: 'broken', attempt: 2 } });
    await tick(4_100);
    expect(prompts).toHaveLength(3);
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(false);
    const errors = errorsOn(events);
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0])).toContain('the agent fell over in a way nobody named');
    const users = events.filter((e) => e.type === 'chat.message' && e.role === 'user');
    expect(users).toHaveLength(1);
    await tick(60_000);
    expect(prompts).toHaveLength(3);
    daemon.shutdown();
  });

  it('does not retry a refusal that names itself permanent', async () => {
    const { daemon, events, prompts, folder } = setup(
      () => new TurnFailedError('API Error: 400 invalid_request_error', undefined, false, true),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'l1' });
    await tick(60_000);
    expect(prompts).toHaveLength(1);
    expect(errorsOn(events)).toHaveLength(1);
    daemon.shutdown();
  });
});
