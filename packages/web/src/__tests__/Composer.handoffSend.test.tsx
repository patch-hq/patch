// While the turn is parked on a hand-off, a typed message ends it: the send
// button says so (the server states `messageEffect`, spec/14 § Running-turn
// controls). An approval or question changes nothing on the button.

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Composer } from '../components/Composer.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { clearHosts, reportAccount } from './presenceHelpers.js';

function mount(chatStatus: Record<string, unknown>, text: string): HTMLElement {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'default' as const,
      name: 'c1',
      folder: 'foo',
      chatStatus: chatStatus as never,
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
    },
  ]);
  render(
    <MemoryRouter>
      <Composer chatId="c1" hostId="d1" onSend={async () => true} onStartVoiceNote={() => {}} />
    </MemoryRouter>,
  );
  if (text) {
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: text } });
  }
  return screen.getByTestId('send-btn');
}

beforeEach(() => {
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
  reportAccount('d1', true);
});
afterEach(() => {
  cleanup();
  clearHosts();
  useChatStore.getState()._reset();
});

const handoff = {
  state: 'waiting_for_user',
  since: 0,
  waitingOn: 'handoff',
  messageEffect: 'cancels',
};

describe('Composer — sending over a hand-off', () => {
  it('says a typed message ends the hand-off', () => {
    const btn = mount(handoff, 'I signed in');
    expect(btn).toHaveAttribute('aria-label', 'Send and end hand-off');
    expect(btn.title).toMatch(/^Send and end hand-off/);
  });

  it('keeps the plain label with nothing typed', () => {
    const btn = mount(handoff, '');
    expect(btn).toHaveAttribute('aria-label', 'send message');
  });

  it('keeps the plain label while waiting on an approval', () => {
    const btn = mount({ state: 'waiting_for_user', since: 0, waitingOn: 'permission' }, 'hello');
    expect(btn).toHaveAttribute('aria-label', 'send message');
  });
});
