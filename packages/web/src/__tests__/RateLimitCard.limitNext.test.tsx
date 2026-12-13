// The limit card says what happens next (spec/12 § A usage or rate limit): a chat waiting for credit carries on by
// itself, so there is no Continue to press, and the only buttons are ones that can do something.
import { describe, it, expect, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, cleanup } from '@testing-library/react';
import { RateLimitCard } from '../components/RateLimitCard.js';
import { setActiveWs } from '../api/ws.js';
import type { OwedLimit } from '@patch/wire';
import type { ChatRow } from '../stores/types.js';
import { useChatStore } from '../stores/chatStore.js';

function row(over: Partial<ChatRow>): ChatRow {
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'test chat',
      folder: '/tmp/foo',
      chatStatus: { state: 'failed', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      goalSet: null,
      reminder: null,
    },
  ]);
  return { ...useChatStore.getState().chats['c1']!, ...over };
}

const limit = (over: Partial<OwedLimit>): Partial<ChatRow> => ({
  chatStatus: {
    state: 'paused',
    since: 0,
    limit: { scope: 'unknown', message: '', next: 'resume_at_reset', ...over },
  },
});

describe('the limit card', () => {
  afterEach(() => {
    cleanup();
    setActiveWs(null);
  });

  it('with no reset stated draws no countdown, and no button at all with nothing to move to', () => {
    render(
      <MemoryRouter>
        <RateLimitCard row={row(limit({ scope: 'unknown' }))} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('rate-limit-countdown')).toBeNull();
    expect(screen.getByTestId('rate-limit-next').textContent).toMatch(/by itself/);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
