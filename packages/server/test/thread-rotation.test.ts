// Scheduled special-thread session rotation (spec/06 § Session rotation).
// The judgement (the digest, the actual session swap) is the host's
// (`SpecialThread.rotate`); what's tested here is the deterministic
// half — when a rotation fires, which threads it skips, and that it fires at
// most once per thread per day.

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { ChatRegistry } from '../src/chat-registry.js';
import { ThreadRotator } from '../src/thread-rotation.js';
import { DEFAULT_SETTINGS, type AccountSettings } from '../src/settings.js';
import { SharedSettingsService } from '../src/shared-settings.js';
import { memoryKeyStore } from './helpers/key-store.js';
import { turnEnded, turnStarted } from './support/turn-facts.js';

const logger = pino({ level: 'silent' });

function spawned(chatId: string): WireEvent {
  return {
    type: 'chat.spawned',
    chatId,
    hostId: 'hetzner',
    folder: '/home/tom/.patch/threads/manager',
    seq: 1,
    ts: 0,
  } as WireEvent;
}

function state(chatId: string, over: Partial<Record<string, unknown>> = {}): WireEvent {
  return {
    type: 'chat.state',
    chatId,
    hostId: 'hetzner',
    activity: 'idle',
    permissionMode: 'auto',
    folder: '/home/tom/.patch/threads/manager',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    ...over,
  } as WireEvent;
}

describe('ThreadRotator', () => {
  let chats: ChatRegistry;
  let rotated: string[];
  let settings: AccountSettings;
  let rotator: ThreadRotator;
  let clockDate: Date;

  beforeEach(() => {
    chats = new ChatRegistry({ logger });
    rotated = [];
    settings = { ...DEFAULT_SETTINGS, rotationTime: '02:00', timezone: 'UTC' };
    clockDate = new Date('2026-08-24T02:00:00Z');
    rotator = new ThreadRotator({
      chats,
      settings: () => settings,
      rotate: (chatId) => rotated.push(chatId),
      logger,
      clock: () => clockDate,
    });
  });

  function seed(chatId: string, over: Partial<Record<string, unknown>> = {}): void {
    chats.observe(spawned(chatId));
    chats.observe(state(chatId, over));
  }

  test('does nothing outside the configured minute', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    clockDate = new Date('2026-08-24T02:01:00Z');
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
  });

  test("reads rotationTime in the account zone, not the clock's own", () => {
    seed(SPECIAL_THREAD_IDS.manager);
    settings = { ...settings, timezone: 'Europe/London' };
    // 02:00Z in August is 03:00 in London (BST): not the minute.
    expect(rotator.tick()).toBe(false);
    // 01:00Z is 02:00 BST.
    clockDate = new Date('2026-08-24T01:00:00Z');
    expect(rotator.tick()).toBe(true);
  });

  test('with no account zone it does not rotate', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    settings = { ...settings, timezone: '' };
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
  });

  test('rotates the registered special thread at the configured minute', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    expect(rotator.tick()).toBe(true);
    expect(rotated).toEqual([SPECIAL_THREAD_IDS.manager]);
  });

  test('skips a thread that has not been registered yet', () => {
    // Nothing seeded at all — a fresh install whose host hasn't
    // bootstrapped the special threads.
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
  });

  test('skips a disabled thread — nothing accumulating to rotate away from', () => {
    seed(SPECIAL_THREAD_IDS.manager, { disabled: true });
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
  });

  test('skips a thread mid-turn, and does not retry it later the same day', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    chats.observe(turnStarted(SPECIAL_THREAD_IDS.manager));
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
    // Same minute, chat finishes its turn — still not retried today; the
    // day-key was already consumed at the first attempt.
    chats.observe(turnEnded(SPECIAL_THREAD_IDS.manager));
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
  });

  test('fires at most once per thread per day, even ticked repeatedly through the minute', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    expect(rotator.tick()).toBe(true);
    expect(rotator.tick()).toBe(false);
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([SPECIAL_THREAD_IDS.manager]);
  });

  test('rotates again the next day at the same minute', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    expect(rotator.tick()).toBe(true);
    clockDate = new Date('2026-08-25T02:00:00Z');
    expect(rotator.tick()).toBe(true);
    expect(rotated).toEqual([SPECIAL_THREAD_IDS.manager, SPECIAL_THREAD_IDS.manager]);
  });

  test('rotationEnabled: false suppresses every rotation', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    settings = { ...settings, rotationEnabled: false };
    expect(rotator.tick()).toBe(false);
    expect(rotated).toEqual([]);
  });
});

// The toggle's whole chain on the server: the write the Settings page makes
// (`SharedSettingsService.update`), the file it persists, a server restart
// reading that file back, and the rotator reading the restarted service.
describe('ThreadRotator against the real settings store', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-rotation-settings-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const makeService = () =>
    new SharedSettingsService({
      hostName: (id) => id,
      hostGone: (id) => `${id} is offline`,
      dataDir: dir,
      keyStore: memoryKeyStore(dir),
      sendToHost: () => {},
      onlineHostIds: () => [],
      broadcast: () => {},
      validateClaude: async () => ({ kind: 'valid' }),
      validateOpenAIKey: async () => ({ ok: true }),
    });

  function rotatorOver(service: SharedSettingsService, rotated: string[]): ThreadRotator {
    const chats = new ChatRegistry({ logger });
    chats.observe(spawned(SPECIAL_THREAD_IDS.manager));
    chats.observe(state(SPECIAL_THREAD_IDS.manager));
    return new ThreadRotator({
      chats,
      settings: () => ({ ...service.current(), timezone: 'UTC' }),
      rotate: (chatId) => rotated.push(chatId),
      logger,
      clock: () => new Date('2026-10-07T02:00:00Z'),
    });
  }

  test('rotationEnabled: false survives a restart and still suppresses rotation', () => {
    makeService().update({ rotationEnabled: false });
    const rotated: string[] = [];
    expect(rotatorOver(makeService(), rotated).tick()).toBe(false);
    expect(rotated).toEqual([]);
  });

  test('turning it back on rotates at the scheduled minute', () => {
    const service = makeService();
    service.update({ rotationEnabled: false });
    service.update({ rotationEnabled: true });
    const rotated: string[] = [];
    expect(rotatorOver(makeService(), rotated).tick()).toBe(true);
    expect(rotated).toEqual([SPECIAL_THREAD_IDS.manager]);
  });
});
