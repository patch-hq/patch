// Snooze (spec/04-chats-and-folders.md § Snooze) — patch/todo.md: "ability to
// snooze a chat for 2, 5, 30, 1 hour, 1 day, next week or custom amount of
// time, like in gmail".
//
// A snooze is an absolute `snoozedUntil` timestamp on the chat, persisted in
// meta.json and orthogonal to `status`: the chat stays `active` and keeps
// running, it just leaves the active list until its wake time, then comes back
// on its own (the host arms a timer; timers are re-armed on hydrate so a
// restart mid-snooze still wakes the chat).

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SNOOZE_UNTIL_COMPLETE, type WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { ChatNotFoundError } from '../src/chat/errors.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const T0 = 1_700_000_000_000;

function setup(opts: { now?: () => number; home?: string } = {}) {
  const home = opts.home ?? mkdtempSync(join(tmpdir(), 'patch-snooze-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-snooze-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  let id = 0;
  const claudeRoot = mkdtempSync(join(tmpdir(), 'patch-snooze-claude-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: opts.now ?? (() => T0),
    generateChatId: () => `chat-${++id}`,
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: claudeRoot }),
  });
  return { daemon, events, home, folder, metaStore };
}

function snoozedUntilOf(events: WireEvent[]): number | null | undefined {
  const ev = [...events].reverse().find((e) => e.type === 'chat.state');
  return ev && 'snoozedUntil' in ev ? (ev.snoozedUntil as number | null) : undefined;
}

describe('Host snooze (spec/04 § Snooze)', () => {
  it('setSnoozed persists snoozedUntil to meta.json and emits it on chat.state', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    expect(metaStore.read(chatId)?.snoozedUntil ?? null).toBe(null);
    events.length = 0;
    const until = T0 + 60_000;
    await daemon.snooze.set(chatId, until);
    expect(snoozedUntilOf(events)).toBe(until);
    expect(metaStore.read(chatId)?.snoozedUntil).toBe(until);
    // Snooze is NOT archive/delete — the chat is still active.
    expect(daemon.chatState.get(chatId)?.status).toBe('active');
    daemon.shutdown();
  });

  it('a snoozed chat leaves the default list and appears in the snoozed-only list', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.snooze.set(chatId, T0 + 60_000);
    expect(daemon.listWithFilter().some((c) => c.chatId === chatId)).toBe(false);
    expect(daemon.listWithFilter({ snoozed: 'only' }).some((c) => c.chatId === chatId)).toBe(true);
    expect(daemon.listWithFilter({ snoozed: 'include' }).some((c) => c.chatId === chatId)).toBe(
      true,
    );
    daemon.shutdown();
  });

  it('unsnooze (null) returns the chat to the active list immediately', async () => {
    const { daemon, folder, events, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.snooze.set(chatId, T0 + 60_000);
    events.length = 0;
    await daemon.snooze.set(chatId, null);
    expect(snoozedUntilOf(events)).toBe(null);
    expect(metaStore.read(chatId)?.snoozedUntil).toBe(null);
    expect(daemon.listWithFilter().some((c) => c.chatId === chatId)).toBe(true);
    expect(daemon.listWithFilter({ snoozed: 'only' }).some((c) => c.chatId === chatId)).toBe(false);
    daemon.shutdown();
  });

  it('the armed timer clears snoozedUntil and re-emits chat.state when it fires', async () => {
    vi.useFakeTimers();
    try {
      let clock = T0;
      const { daemon, folder, events, metaStore } = setup({ now: () => clock });
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.snooze.set(chatId, T0 + 60_000);
      events.length = 0;
      clock = T0 + 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(snoozedUntilOf(events)).toBe(null);
      expect(metaStore.read(chatId)?.snoozedUntil).toBe(null);
      expect(daemon.listWithFilter().some((c) => c.chatId === chatId)).toBe(true);
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a timed snooze ends at its time even with a goal open', async () => {
    vi.useFakeTimers();
    try {
      let clock = T0;
      const { daemon, folder, metaStore } = setup({ now: () => clock });
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.goals.setProse(chatId, 'Get the quote');
      await daemon.snooze.set(chatId, T0 + 60_000);
      clock = T0 + 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(daemon.chatState.get(chatId)?.snoozedUntil).toBe(null);
      expect(metaStore.read(chatId)?.snoozedUntil).toBe(null);
      expect(daemon.chatState.get(chatId)?.goalSet?.goals[0]?.title).toBe('Get the quote');
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('wakes on the wall clock even when the host slept through the timer (monotonic timers pause during sleep)', async () => {
    vi.useFakeTimers();
    try {
      let clock = T0;
      const { daemon, folder, events, metaStore } = setup({ now: () => clock });
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.snooze.set(chatId, T0 + 3_600_000);
      events.length = 0;
      // The wall clock passes the wake time but the timer's own clock has only
      // advanced a minute, as on a laptop that slept.
      clock = T0 + 3_600_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(snoozedUntilOf(events)).toBe(null);
      expect(metaStore.read(chatId)?.snoozedUntil).toBe(null);
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('waking does not disturb lastUpdated (the chat returns exactly as it left)', async () => {
    vi.useFakeTimers();
    try {
      let clock = T0;
      const { daemon, folder } = setup({ now: () => clock });
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.snooze.set(chatId, T0 + 60_000);
      const before = daemon.chatState.get(chatId)!.lastUpdated;
      clock = T0 + 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(daemon.chatState.get(chatId)?.lastUpdated).toBe(before);
      daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a snoozedUntil in the past (NO FALLBACK to "now")', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await expect(daemon.snooze.set(chatId, T0 - 1)).rejects.toThrow(/past/i);
    daemon.shutdown();
  });

  it('rejects snoozing a special thread', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, chatId: 'thread_manager' });
    await expect(daemon.snooze.set(chatId, T0 + 60_000)).rejects.toThrow(/special/i);
    daemon.shutdown();
  });

  it('refuses the retired until-done sentinel and snoozes nothing', async () => {
    const { daemon, folder } = setup();
    const id = await daemon.spawner.spawn({ folder });
    await expect(daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE)).rejects.toThrow(
      /no longer supported/,
    );
    expect(daemon.chatState.get(id)?.snoozedUntil).toBeNull();
    daemon.shutdown();
  });

  it('setSnoozed on an unknown chat → ChatNotFoundError', async () => {
    const { daemon } = setup();
    await expect(daemon.snooze.set('nope', T0 + 1000)).rejects.toThrow(ChatNotFoundError);
    daemon.shutdown();
  });

  it('hydrate re-arms a future snooze and clears one that lapsed while down', async () => {
    vi.useFakeTimers();
    try {
      let clock = T0;
      const first = setup({ now: () => clock });
      const lapsed = await first.daemon.spawner.spawn({ folder: first.folder });
      const future = await first.daemon.spawner.spawn({ folder: first.folder });
      await first.daemon.snooze.set(lapsed, T0 + 10_000);
      await first.daemon.snooze.set(future, T0 + 600_000);
      first.daemon.shutdown();

      // Restart: the clock has moved past the first snooze but not the second.
      clock = T0 + 60_000;
      const second = setup({ now: () => clock, home: first.home });
      second.daemon.startup.hydrate();
      expect(second.daemon.chatState.get(lapsed)?.snoozedUntil).toBe(null);
      expect(second.metaStore.read(lapsed)?.snoozedUntil).toBe(null);
      expect(second.daemon.listWithFilter().some((c) => c.chatId === lapsed)).toBe(true);
      // The future one is still snoozed, and its timer was re-armed.
      expect(second.daemon.listWithFilter().some((c) => c.chatId === future)).toBe(false);
      second.events.length = 0;
      clock = T0 + 600_000;
      await vi.advanceTimersByTimeAsync(600_000);
      expect(second.metaStore.read(future)?.snoozedUntil).toBe(null);
      expect(second.daemon.listWithFilter().some((c) => c.chatId === future)).toBe(true);
      second.daemon.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a snooze from before snooze was a timer only', () => {
  it('ends on host start as work finished, closes its record and returns the chat to the list', async () => {
    const first = setup();
    const id = await first.daemon.spawner.spawn({ folder: first.folder });
    await first.daemon.snooze.set(id, T0 + 600_000);
    first.metaStore.update(id, (m) => ({
      ...m,
      snoozedUntil: SNOOZE_UNTIL_COMPLETE,
      snoozeRecords: m.snoozeRecords!.map((r) => ({ ...r, until: SNOOZE_UNTIL_COMPLETE })),
    }));
    first.daemon.shutdown();

    const second = setup({ home: first.home });
    second.daemon.startup.hydrate();
    expect(second.daemon.chatState.get(id)?.snoozedUntil).toBeNull();
    expect(second.metaStore.read(id)?.snoozedUntil).toBeNull();
    expect(second.daemon.chatState.get(id)!.snoozeRecords.at(-1)).toMatchObject({
      endedAt: T0,
      endCause: 'done',
    });
    expect(second.daemon.listWithFilter().some((c) => c.chatId === id)).toBe(true);
    second.daemon.shutdown();
  });
});

describe('hide / snooze move lastUpdated (a surface tells them from a stale roster)', () => {
  it('snoozing, unsnoozing and hiding each advance lastUpdated', async () => {
    const { daemon, folder } = setup({ now: () => T0 });
    const chatId = await daemon.spawner.spawn({ folder });
    const seen = [daemon.chatState.get(chatId)!.lastUpdated];
    await daemon.snooze.set(chatId, T0 + 60_000);
    seen.push(daemon.chatState.get(chatId)!.lastUpdated);
    await daemon.snooze.set(chatId, null);
    seen.push(daemon.chatState.get(chatId)!.lastUpdated);
    await daemon.lifecycle.setHidden(chatId, true);
    seen.push(daemon.chatState.get(chatId)!.lastUpdated);
    await daemon.lifecycle.setHidden(chatId, false);
    seen.push(daemon.chatState.get(chatId)!.lastUpdated);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]!);
    daemon.shutdown();
  });
});
