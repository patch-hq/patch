// lib/queuedActions.ts — what saving an edit to a queued message sends.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  editQueuedMessage,
  promoteMessage,
  takeSentEdit,
  unqueueMessage,
} from '../src/lib/queuedActions.js';
import type { ChatEventEntry } from '../src/chat/types.js';
import { outbox, usePresenceStore } from '../src/index.js';
import { wire, toasts } from './memory.js';

const queued = (extra: Record<string, unknown> = {}): ChatEventEntry =>
  ({
    seq: -1,
    kind: 'message',
    role: 'user',
    content: 'later',
    localId: 'L1',
    queued: true,
    at: 0,
    ...extra,
  }) as unknown as ChatEventEntry;

beforeEach(() => {
  usePresenceStore.setState({ connection: 'connected' });
  wire.reset();
  toasts.reset();
});

describe('editQueuedMessage', () => {
  it('saves new text as an edit', async () => {
    editQueuedMessage('c1', queued(), 'sooner');
    await vi.waitFor(() =>
      expect(wire.sent).toContainEqual({
        type: 'chat.edit_queued_request',
        chatId: 'c1',
        localId: 'L1',
        message: 'sooner',
      }),
    );
  });

  it.each([[''], ['   '], ['\n'], [' \n\t ']])(
    'emptying it (%j) with nothing attached removes it instead of queueing a blank turn',
    async (text) => {
      editQueuedMessage('c1', queued({ localId: `L-${JSON.stringify(text)}` }), text);
      await vi.waitFor(() => expect(wire.sent).toHaveLength(1));
      expect(wire.sent[0]).toMatchObject({ type: 'chat.unqueue_request', chatId: 'c1' });
    },
  );

  it('a blank edit keeps a message that still carries attachments', async () => {
    const entry = queued({
      attachments: [{ id: 'a', name: 'f', mimeType: 'text/plain', kind: 'document' }],
    });
    editQueuedMessage('c1', entry, '  ');
    await vi.waitFor(() =>
      expect(wire.sent[0]).toMatchObject({ type: 'chat.edit_queued_request' }),
    );
  });

  it('is kept for the link when the edit cannot be sent, and sent when it can', async () => {
    wire.down = true;
    editQueuedMessage('c1', queued({ localId: 'L7' }), 'sooner');
    await new Promise((r) => setTimeout(r, 0));
    expect(wire.sent).toHaveLength(0);
    expect(toasts.errors).toHaveLength(0);
    wire.down = false;
    outbox.reconnected();
    await vi.waitFor(() => expect(wire.sent).toHaveLength(1));
  });
});

describe('unqueueMessage and promoteMessage', () => {
  it('send their frames, each message in a lane of its own', async () => {
    unqueueMessage('c1', 'L1');
    promoteMessage('c1', 'L2');
    await vi.waitFor(() => expect(wire.sent).toHaveLength(2));
    expect(wire.sent).toEqual([
      { type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' },
      { type: 'chat.promote_request', chatId: 'c1', localId: 'L2' },
    ]);
  });
});

describe('takeSentEdit', () => {
  it('hands back the sent edit text once', () => {
    editQueuedMessage('c1', queued({ localId: 'L9' }), 'sooner');
    expect(takeSentEdit('L9')).toBe('sooner');
    expect(takeSentEdit('L9')).toBeUndefined();
  });
});
