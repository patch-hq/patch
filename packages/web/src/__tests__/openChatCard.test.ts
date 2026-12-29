// Opening a chat on a decision card (spec/14 § Decision cards): from the bell, a notification or the Inbox, each time.

import { describe, it, expect, beforeEach } from 'vitest';
import { useDeckStore } from '@patch/client';

import { openChatCard, openPath } from '../lib/open.js';

beforeEach(() => {
  useDeckStore.setState({ decks: {} });
});

describe('opening a chat on a card', () => {
  it('opens the card in the dock', () => {
    openChatCard('c1', 'd1');
    expect(useDeckStore.getState().decks['c1']).toMatchObject({ open: true, currentId: 'd1' });
  });

  it('opens it again after it was folded, with the chat already open and nothing else changed', () => {
    openChatCard('c1', 'd1');
    useDeckStore.getState().fold('c1');
    expect(useDeckStore.getState().decks['c1']?.open).toBe(false);
    openChatCard('c1', 'd1');
    expect(useDeckStore.getState().decks['c1']).toMatchObject({ open: true, currentId: 'd1' });
  });

  it('a link that names a card opens it each time too', () => {
    openPath('/chats/c1?card=d2');
    useDeckStore.getState().fold('c1');
    openPath('/chats/c1?card=d2');
    expect(useDeckStore.getState().decks['c1']).toMatchObject({ open: true, currentId: 'd2' });
  });

  it('a chat with no card named leaves the dock as it is', () => {
    openChatCard('c1');
    expect(useDeckStore.getState().decks['c1']).toBeUndefined();
  });
});
