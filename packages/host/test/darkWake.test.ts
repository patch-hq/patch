// A closed-lid Mac on battery sleeps regardless of the sleep guard, and spends
// the night in seconds-long dark wakes. A turn is held until the host is fully
// awake (macOS says which wake it is in).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createDarkWake, type DarkWake } from '../src/darkWake.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function countingBackend() {
  let calls = 0;
  const backend: SdkBackend = withSessions({
    async *run() {
      calls++;
      yield { type: 'result', sessionId: 'S' };
    },
  });
  return { backend, calls: () => calls };
}

function makeHost(backend: SdkBackend, darkWake: DarkWake, tag: string) {
  const home = mkdtempSync(join(tmpdir(), `patch-${tag}-`));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), `patch-${tag}-f-`)));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: `d-${tag}`,
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService(), { darkWake }),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => `chat-${tag}-${++id}`,
    darkWake,
  });
  return { daemon, folder, events };
}

const states = (events: WireEvent[]): ChatStateEvent[] =>
  asServerSees(events).filter((e): e is ChatStateEvent => e.type === 'chat.state');

describe('the wake gate', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds a turn through a dark wake, visibly, and runs it on a full wake', async () => {
    const awake = { v: false };
    const { backend, calls } = countingBackend();
    const { daemon, folder, events } = makeHost(
      backend,
      { isFullyAwake: async () => awake.v },
      'dark',
    );
    void daemon.spawner.spawn({ folder, prompt: 'x' });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(calls()).toBe(0);
    expect(states(events).at(-1)?.waitingForWakeSince).toEqual(expect.any(Number));
    awake.v = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls()).toBe(1);
    expect(states(events).at(-1)?.waitingForWakeSince).toBeNull();
    daemon.shutdown();
  });

  it('a stop while the turn is held ends it, and it never runs', async () => {
    const awake = { v: false };
    const { backend, calls } = countingBackend();
    const { daemon, folder, events } = makeHost(
      backend,
      { isFullyAwake: async () => awake.v },
      'stop',
    );
    void daemon.spawner.spawn({ folder, prompt: 'x' });
    await vi.advanceTimersByTimeAsync(30_000);
    const chatId = states(events).at(-1)!.chatId;
    await daemon.stopChat(chatId, 'user');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(states(events).at(-1)?.waitingForWakeSince).toBeNull();
    awake.v = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls()).toBe(0);
    daemon.shutdown();
  });
});

describe('darkWake', () => {
  const FULL =
    'Current System Capabilities are: CPU Graphics Audio Network \nCurrent Power State: 4\n';
  const DARK = 'Current System Capabilities are: CPU Network Disk \nCurrent Power State: 4\n';

  it('reads a full wake from Graphics being among the capabilities', async () => {
    let out = FULL;
    const w = createDarkWake({
      logger: silent,
      platform: 'darwin',
      readSystemState: async () => out,
      readSleepHold: async () => "Now drawing from 'Battery Power'\n",
    });
    expect(await w.isFullyAwake()).toBe(true);
    out = DARK;
    expect(await w.isFullyAwake()).toBe(false);
  });

  it('treats a dark wake held on mains power by PreventSystemSleep as awake', async () => {
    const HELD = 'Assertion status system-wide:\n   PreventSystemSleep             1\n';
    const FREE = 'Assertion status system-wide:\n   PreventSystemSleep             0\n';
    const AC = "Now drawing from 'AC Power'\n";
    const BATT = "Now drawing from 'Battery Power'\n";
    let hold = HELD + AC;
    const w = createDarkWake({
      logger: silent,
      platform: 'darwin',
      readSystemState: async () => DARK,
      readSleepHold: async () => hold,
    });
    expect(await w.isFullyAwake()).toBe(true);
    hold = HELD + BATT;
    expect(await w.isFullyAwake()).toBe(false);
    hold = FREE + AC;
    expect(await w.isFullyAwake()).toBe(false);
  });

  it('holds a dark wake, loudly, when it cannot read the sleep assertions', async () => {
    const error = vi.fn();
    const logger = { ...silent, error, info: vi.fn() } as unknown as pino.Logger;
    const w = createDarkWake({
      logger,
      platform: 'darwin',
      readSystemState: async () => DARK,
      readSleepHold: async () => {
        throw new Error('pmset missing');
      },
    });
    expect(await w.isFullyAwake()).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });

  it('is always awake off macOS', async () => {
    const read = vi.fn(async () => DARK);
    const w = createDarkWake({ logger: silent, platform: 'linux', readSystemState: read });
    expect(await w.isFullyAwake()).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it('says so loudly when it cannot read the wake state, and does not hold turns on it', async () => {
    const error = vi.fn();
    const logger = { ...silent, error, info: vi.fn() } as unknown as pino.Logger;
    const w = createDarkWake({
      logger,
      platform: 'darwin',
      readSystemState: async () => {
        throw new Error('pmset missing');
      },
    });
    expect(await w.isFullyAwake()).toBe(true);
    expect(error).toHaveBeenCalledOnce();
  });
});
