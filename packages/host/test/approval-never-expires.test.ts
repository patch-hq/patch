// An unanswered tool approval has no clock: the agent stays paused on it until a person answers or the turn is
// stopped (spec/10 § Asking a person). Only the agent's own question expires (question-expiry-*.test.ts).
//
// Driven through the mock backend's `[[bash-permission]]` trigger under the blocking `default` mode.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';

/** Far past the hour an approval used to get, and past any question window. */
const A_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-permexp-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-permexp-folder-')));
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
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    permissionModeDefault: 'default',
  });
  return { daemon, events, folder };
}

function permissionRequest(events: WireEvent[]): { requestId: string } {
  const req = events.find((e) => e.type === 'chat.permission_request');
  expect(req).toBeDefined();
  return req as unknown as { requestId: string };
}

function bashResult(events: WireEvent[]): { result: string } | undefined {
  return events.find((e) => e.type === 'chat.tool_result' && e.tool === 'Bash') as
    | { result: string }
    | undefined;
}

describe('an unanswered tool approval', () => {
  it('waits however long it takes, and the chat stays waiting on the person', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder, prompt: '[[bash-permission]]' });
      await vi.advanceTimersByTimeAsync(50);
      const req = permissionRequest(events) as { requestId: string; expiry?: unknown };
      expect(req.expiry).toBeUndefined();
      expect(daemon.chatState.get(chatId)?.activity).toBe('awaiting-permission');

      await vi.advanceTimersByTimeAsync(A_WEEK_MS);
      expect(daemon.chatState.get(chatId)?.activity).toBe('awaiting-permission');
      expect(daemon.permissions.hasPending(chatId)).toBe(true);
      expect(bashResult(events)).toBeUndefined();

      daemon.permissions.respond({ requestId: req.requestId, decision: 'approve' });
      await vi.advanceTimersByTimeAsync(50);
      expect(bashResult(events)).toBeDefined();
      expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells no chat that it ran out, whichever agent runs it', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder } = setup();
      const models = ['openai/gpt-5.5', 'acp/gemini/gemini-2.5-pro', undefined];
      const chats = await Promise.all(
        models.map((model) =>
          daemon.spawner.spawn({
            folder,
            prompt: '[[bash-permission]]',
            ...(model ? { model } : {}),
          }),
        ),
      );
      await vi.advanceTimersByTimeAsync(50);
      await vi.advanceTimersByTimeAsync(A_WEEK_MS);
      for (const chatId of chats) expect(daemon.permissions.hasPending(chatId)).toBe(true);
      expect(events.filter((e) => e.type === 'chat.message' && e.role === 'user')).toHaveLength(
        chats.length,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
