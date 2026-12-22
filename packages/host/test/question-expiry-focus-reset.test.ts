// spec/02 § Questions are not approvals — a pending question's deadline is
// reset by `chat.focus_change` (Todoist: "the question timer should
// reset when you view the chat, and then start again when unfocused"): every
// edge that touches its chat, gained or lost, gives it a fresh full window.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { QUESTION_EXPIRY_SECONDS_DEFAULT } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { APPROVAL_ANSWER_TIMEOUT_MS } from '../src/chat/permissionPolicy.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const NOW = 1_700_000_000_000;
const WINDOW_MS = QUESTION_EXPIRY_SECONDS_DEFAULT * 1000;

function setup(opts: { permissionModeDefault?: 'default' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-qfocus-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-qfocus-folder-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW,
    generateChatId: () => `chat-${++id}`,
    ...(opts.permissionModeDefault ? { permissionModeDefault: opts.permissionModeDefault } : {}),
  });
  return { daemon, events, folder };
}

function request(events: WireEvent[]): { requestId: string; chatId: string } {
  const req = events.find((e) => e.type === 'chat.permission_request');
  expect(req, 'no chat.permission_request was emitted').toBeDefined();
  return req as unknown as { requestId: string; chatId: string };
}

function expiryUpdates(
  events: WireEvent[],
): { chatId: string; requestId: string; expiry: { at: number; windowMs: number } }[] {
  return events.filter((e) => e.type === 'chat.permission_expiry_update') as unknown as {
    chatId: string;
    requestId: string;
    expiry: { at: number; windowMs: number };
  }[];
}

function response(events: WireEvent[]): { decision: string } | undefined {
  return events.find((e) => e.type === 'chat.permission_response') as
    | { decision: string }
    | undefined;
}

describe('a question timer resets on chat.focus_change', () => {
  it('gaining focus holds the countdown at a full window: it never runs down while focused', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);
      const { requestId } = request(events);

      // Most of the original window elapses with nobody looking.
      await vi.advanceTimersByTimeAsync(WINDOW_MS - 10_000);
      expect(response(events)).toBeUndefined();

      // the user opens the chat.
      daemon.permissions.noteFocus('surface-1', chatId);

      const updates = expiryUpdates(events);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        chatId,
        requestId,
        expiry: { windowMs: WINDOW_MS, paused: true },
      });

      // Far longer than any window: still pending, the user is looking at it.
      await vi.advanceTimersByTimeAsync(WINDOW_MS * 5);
      expect(response(events)).toBeUndefined();
      expect(daemon.chatState.get(chatId)?.activity).toBe('awaiting-permission');
    } finally {
      vi.useRealTimers();
    }
  });

  it('losing focus restarts a full running window', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);

      daemon.permissions.noteFocus('surface-1', chatId); // gained: paused
      await vi.advanceTimersByTimeAsync(WINDOW_MS * 2);
      expect(response(events)).toBeUndefined();

      daemon.permissions.noteFocus('surface-1', null); // lost: runs again
      const updates = expiryUpdates(events);
      expect(updates).toHaveLength(2);
      expect(updates[1]!.expiry.paused).toBeUndefined();

      await vi.advanceTimersByTimeAsync(WINDOW_MS - 10_000);
      expect(response(events)).toBeUndefined();

      await vi.advanceTimersByTimeAsync(20_000);
      expect(response(events)?.decision).toBe('deny');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays paused while a second surface still has the chat open', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);

      daemon.permissions.noteFocus('surface-1', chatId);
      daemon.permissions.noteFocus('surface-2', chatId);
      daemon.permissions.noteFocus('surface-1', null);
      await vi.advanceTimersByTimeAsync(WINDOW_MS * 2);
      expect(response(events)).toBeUndefined();

      daemon.permissions.noteFocus('surface-2', null);
      await vi.advanceTimersByTimeAsync(WINDOW_MS + 1_000);
      expect(response(events)?.decision).toBe('deny');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a question asked while the chat is already focused starts paused', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      daemon.permissions.noteFocus('surface-1', 'chat-1'); // the user is already in the chat
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      expect(chatId).toBe('chat-1');
      await vi.advanceTimersByTimeAsync(50);
      request(events);
      expect(expiryUpdates(events).at(-1)?.expiry.paused).toBe(true);
      await vi.advanceTimersByTimeAsync(WINDOW_MS * 2);
      expect(response(events)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a repeat of the same focus value is not an edge and does not reset', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);

      daemon.permissions.noteFocus('surface-1', chatId);
      daemon.permissions.noteFocus('surface-1', chatId);
      daemon.permissions.noteFocus('surface-1', chatId);
      expect(expiryUpdates(events)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('focus on an unrelated chat does not touch this one', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const folder2 = realpathSync(mkdtempSync(join(tmpdir(), 'patch-qfocus-folder2-')));
      mkdirSync(folder2, { recursive: true });
      const chatA = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);
      const chatB = await daemon.spawner.spawn({
        folder: folder2,
        prompt: '[[ask-user-question]]',
      });
      await vi.advanceTimersByTimeAsync(50);

      daemon.permissions.noteFocus('surface-1', chatA);
      const updates = expiryUpdates(events);
      expect(updates).toHaveLength(1);
      expect(updates[0]?.chatId).toBe(chatA);
      expect(updates.some((u) => u.chatId === chatB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an ordinary tool approval ignores focus — only a question resets this way', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup({ permissionModeDefault: 'default' });
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[bash-permission]]' });
      await vi.advanceTimersByTimeAsync(50);

      daemon.permissions.noteFocus('surface-1', chatId);
      daemon.permissions.noteFocus('surface-1', null);
      expect(expiryUpdates(events)).toHaveLength(0);

      // The approval's own fixed window still governs it, untouched.
      await vi.advanceTimersByTimeAsync(APPROVAL_ANSWER_TIMEOUT_MS + 1000);
      expect(response(events)?.decision).toBe('deny');
    } finally {
      vi.useRealTimers();
    }
  });

  it('question expiry turned off: focus does nothing, nothing to reset', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      daemon.permissions.setQuestionExpiry({ enabled: false });
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);

      expect(() => daemon.permissions.noteFocus('surface-1', chatId)).not.toThrow();
      expect(expiryUpdates(events)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an answered question is never re-armed by a later focus change', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);
      const { requestId } = request(events);

      daemon.permissions.respond({ requestId, decision: 'deny' });
      await vi.advanceTimersByTimeAsync(10);

      daemon.permissions.noteFocus('surface-1', chatId);
      expect(expiryUpdates(events)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a question timer resets on question activity', () => {
  it('typing into the card gives the countdown a fresh window, repeatedly', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
      await vi.advanceTimersByTimeAsync(50);
      const { requestId } = request(events);

      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(WINDOW_MS - 10_000);
        expect(response(events)).toBeUndefined();
        daemon.permissions.noteQuestionActivity(chatId);
      }
      expect(expiryUpdates(events)).toHaveLength(3);
      expect(expiryUpdates(events)[0]).toMatchObject({ chatId, requestId });

      await vi.advanceTimersByTimeAsync(WINDOW_MS + 1_000);
      expect(response(events)?.decision).toBe('deny');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a no-op when nothing is pending', () => {
    const { daemon } = setup();
    expect(() => daemon.permissions.noteQuestionActivity('nope')).not.toThrow();
  });
});
