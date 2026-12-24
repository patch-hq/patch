// What the person pressed in a chat and the server refused is said above that chat's composer
// (spec/12 § Changes on the socket), with what to do about it.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { outbox, submitChange, usePresenceStore } from '@patch/client';
import { ChatChangeNotes } from '../src/components/chat/ChatChangeNotes';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';

const pinChat = vi.fn();

beforeEach(() => {
  resetOutbox();
  pinChat.mockReset().mockRejectedValue(new Error('folder_not_found'));
  mockClientApi({ pinChat });
  usePresenceStore.setState({ connection: 'connected' });
});

describe('a change not sent, in its chat', () => {
  it('says what was refused, and Send again and Discard act on that change', async () => {
    const id = await submitChange('chat.pin', { chatId: 'c1', pinned: true });
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    const r = renderRN(<ChatChangeNotes chatId="c1" />);
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId(`chat-change-note-${id}`)))).toContain(
      'Folder not found',
    );
    await actAsync(async () =>
      findHost(r.root, byTestId(`chat-change-send-again-${id}`)).props['onPress'](),
    );
    expect(pinChat).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    await actAsync(async () =>
      findHost(r.root, byTestId(`chat-change-discard-${id}`)).props['onPress'](),
    );
    expect(outbox.list()).toHaveLength(0);
  });

  it('says nothing for another chat', async () => {
    await submitChange('chat.pin', { chatId: 'c2', pinned: true });
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    const r = renderRN(<ChatChangeNotes chatId="c1" />);
    await actAsync(flush);
    expect(queryHost(r.root, byTestId('chat-change-notes'))).toBeNull();
  });
});
