// The limit card says what happens next (spec/12 § A usage or rate limit): a chat waiting for credit carries on by
// itself, so there is no Continue to press, and the only buttons are ones that can do something.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { RateLimitCard } from '../components/RateLimitCard.js';
import { setActiveWs } from '../api/ws.js';
import type { OwedLimit } from '@patch/wire';
import { type ChatRow, useChatStore, usePreferencesStore } from '@patch/client';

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
      lastActivityAt: 0,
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

  it('a pinned chat offers Automatic and the other account, and its buttons wait for the host after a choice', async () => {
    const sent: unknown[] = [];
    setActiveWs({ send: (e: unknown) => sent.push(e) } as never);
    usePreferencesStore.setState({
      shared: {
        version: 1,
        secrets: {
          claude: ['a', 'b'].map((id) => ({ id, label: id, connected: true })),
          codex: [],
          providerKeys: [],
        },
        hosts: [],
      },
    } as never);
    render(
      <MemoryRouter>
        <RateLimitCard
          row={row({
            model: 'claude-sonnet-5',
            preferredAccountId: 'a',
            ...limit({ scope: 'week' }),
          })}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('rate-limit-headline').textContent).toBe('Weekly limit · a');
    expect(screen.queryByTestId('rate-limit-account-a')).toBeNull();
    fireEvent.click(screen.getByTestId('rate-limit-account-auto'));
    await vi.waitFor(() =>
      expect(sent).toEqual([
        { type: 'chat.account_request', chatId: 'c1', preferredAccountId: null },
      ]),
    );
    expect(screen.getByTestId('rate-limit-account-b').hasAttribute('disabled')).toBe(true);
  });
});
