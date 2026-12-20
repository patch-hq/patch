// spec/02 § Questions are not approvals: `chat.permission_expiry_update`
// moves an already-drawn question card's countdown to a fresh deadline the
// host just reset (`chat.focus_change` touched its chat). Same dispatch
// shape as `ws-voice-permission.test.ts`'s `chat.permission_response` case.

import { FakeSocket as FakeWS } from '@patch/client/testing';
import { installSocket } from './helpers/fakeSocket.js';
import { createWebConnection } from '../connection/index.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { STORE_BATCH_MS } from '@patch/client';
import { useChatStore } from '../stores/chatStore.js';

const QUESTION = {
  type: 'chat.permission_request',
  chatId: 'c1',
  requestId: 'req-1',
  request: { tool: 'AskUserQuestion', args: { questions: [] } },
  seq: 3,
  expiry: { at: 1_700_000_060_000, windowMs: 60_000 },
};

function settleStoreBatch(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, STORE_BATCH_MS + 5));
}

function cardExpiry(): { at: number; windowMs: number } | undefined {
  const entry = useChatStore.getState().timelines['c1']?.find((e) => e.kind === 'permission');
  return (entry as { permissionExpiry?: { at: number; windowMs: number } } | undefined)
    ?.permissionExpiry;
}

describe('ws chat.permission_expiry_update', () => {
  beforeEach(() => {
    installSocket();
    useChatStore.getState()._reset();
  });
  afterEach(() => {
    /* no globals stubbed here beyond WebSocket, replaced fresh each test */
  });

  it('moves the card to the reset deadline once it is already in the timeline', async () => {
    const ws = createWebConnection();
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.open();
    fake.receive(QUESTION);
    await settleStoreBatch();
    expect(cardExpiry()).toEqual({ at: 1_700_000_060_000, windowMs: 60_000 });

    fake.receive({
      type: 'chat.permission_expiry_update',
      chatId: 'c1',
      requestId: 'req-1',
      expiry: { at: 1_700_000_120_000, windowMs: 60_000 },
      seq: 4,
    });
    expect(cardExpiry()).toEqual({ at: 1_700_000_120_000, windowMs: 60_000 });
    ws.close();
  });

  it('still lands correctly when the request and the reset arrive in the same batch window', async () => {
    const ws = createWebConnection();
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.open();
    // Deliberately no settle between the two — the reset must not race ahead
    // of the request that creates the card it is meant to update.
    fake.receive(QUESTION);
    fake.receive({
      type: 'chat.permission_expiry_update',
      chatId: 'c1',
      requestId: 'req-1',
      expiry: { at: 1_700_000_120_000, windowMs: 60_000 },
      seq: 4,
    });
    expect(cardExpiry()).toEqual({ at: 1_700_000_120_000, windowMs: 60_000 });
    ws.close();
  });
});
