// A request answered aloud is resolved by the host, so this surface sent no answer: the host's echo resolves its card
// and takes it off the chat's open requests, which the voice banner shows (spec/07 § Permission prompts during voice).

import { FakeSocket as FakeWS } from '@patch/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newRow, STORE_BATCH_MS, useChatStore } from '@patch/client';
import { createWebConnection } from '../connection/index.js';
import { installSocket } from './helpers/fakeSocket.js';

const PERM = {
  type: 'chat.permission_request',
  chatId: 'c1',
  requestId: 'req-1',
  request: { tool: 'Bash', args: { command: 'rm -rf build' }, description: 'Bash: rm -rf build' },
  seq: 3,
};
const card = () => useChatStore.getState().timelines['c1']!.find((e) => e.kind === 'permission');
const pending = () => useChatStore.getState().chats['c1']!.pendingPermissions;

describe('a request answered aloud', () => {
  beforeEach(() => {
    installSocket();
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useChatStore.getState().adoptRow(newRow('c1', 'h1', '/x'));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Unsettled, the request and its echo arrive inside the same store batch window: the queued request must land before
  // it is resolved, or its card would be left pending on what was already answered.
  it.each([
    ['approve', true],
    ['deny', false],
  ] as const)('resolves to %s (settled first: %s)', async (decision, settled) => {
    const ws = createWebConnection();
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.open();
    fake.receive(PERM);
    if (settled) {
      await new Promise((resolve) => setTimeout(resolve, STORE_BATCH_MS + 5));
      expect(card()).toBeDefined();
      expect(card()!.permissionResolved).toBeUndefined();
      expect(pending()).toHaveLength(1);
    }
    fake.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'req-1',
      approve: decision === 'approve',
      decision,
    });
    expect(card()!.permissionResolved).toBe(decision);
    expect(pending()).toHaveLength(0);
    ws.close();
  });
});
