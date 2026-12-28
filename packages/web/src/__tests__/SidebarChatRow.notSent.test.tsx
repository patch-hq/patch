// A refused archive, delete or hide stays on the chat's own row in the list, with the line and what to do about it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApiError, api as sharedApi, outbox, submitChange, type ChatRow } from '@patch/client';
import { ChatRowView } from '../components/SidebarChatRow.js';

afterEach(() => {
  vi.restoreAllMocks();
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});

const row = {
  chatId: 'c1',
  hostId: 'h1',
  name: 'Kept',
  folder: '/p',
  chatStatus: { state: 'idle', since: 0 },
  status: 'active',
  pinned: false,
  pinnedAt: null,
  lastUpdated: 1,
  lastActivityAt: Date.now() - 3_600_000,
} as unknown as ChatRow;

describe('the sidebar row of a refused change', () => {
  it('says the archive was not sent, and sends it again or discards it', async () => {
    const archive = vi
      .spyOn(sharedApi, 'archiveChat')
      .mockRejectedValueOnce(new ApiError(400, 'x', { error: 'x', message: 'chat is locked' }))
      .mockResolvedValue(undefined as never);
    render(
      <MemoryRouter>
        <ChatRowView row={row} />
      </MemoryRouter>,
    );
    await submitChange('chat.archive', { chatId: 'c1', archived: true });
    expect(await screen.findByTestId('delivery-failed')).toHaveTextContent('Not sent');
    fireEvent.click(screen.getByTestId('delivery-retry'));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('delivery-failed')).toBeNull());
  });

  it('keeps a refused delete on the row until it is discarded', async () => {
    vi.spyOn(sharedApi, 'deleteChat').mockRejectedValue(
      new ApiError(400, 'x', { error: 'x', message: 'no' }),
    );
    render(
      <MemoryRouter>
        <ChatRowView row={row} />
      </MemoryRouter>,
    );
    await submitChange('chat.delete', { chatId: 'c1', deleted: true });
    fireEvent.click(await screen.findByTestId('delivery-discard'));
    expect(screen.queryByTestId('delivery-failed')).toBeNull();
    expect(outbox.list()).toHaveLength(0);
  });
});
