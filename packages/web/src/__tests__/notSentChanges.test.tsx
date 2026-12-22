// A change the server refused, or that ran out of its hour, stays visible where it was made, with the two things to do about it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiError, api as sharedApi, changeLanded, outbox, submitChange } from '@patch/client';
import { NotSentChanges } from '../chat/timeline/DeliveryStatus.js';
import { watchChangeNotices } from '../lib/changeNotices.js';
import { useUiStore } from '../stores/uiStore.js';

afterEach(() => vi.restoreAllMocks());

describe('NotSentChanges', () => {
  it('shows a refused change in plain words, the server’s text only under Details, and sends it again or discards it', async () => {
    const pin = vi
      .spyOn(sharedApi, 'pinChat')
      .mockRejectedValueOnce(new ApiError(400, 'x', { error: 'x', message: 'chat is locked' }))
      .mockResolvedValue(undefined as never);
    render(<NotSentChanges lane="c1" />);
    expect(screen.queryByTestId('not-sent-changes')).toBeNull();
    await submitChange('chat.pin', { chatId: 'c1', pinned: true });
    expect(await screen.findByTestId('delivery-failed')).toHaveTextContent(
      'Pin · Not sent: Host refused',
    );
    expect(screen.getByTestId('delivery-details')).toHaveTextContent('x: chat is locked');
    fireEvent.click(screen.getByTestId('delivery-retry'));
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('not-sent-changes')).toBeNull());
  });

  it('a change the server could not take yet is held, not shown as not sent, and goes when the host returns', async () => {
    const pin = vi
      .spyOn(sharedApi, 'pinChat')
      .mockRejectedValueOnce(
        new ApiError(503, 'x', { error: 'daemon_unavailable', message: 'host is not known' }),
      )
      .mockResolvedValue(undefined as never);
    render(<NotSentChanges lane="c3" />);
    await submitChange('chat.pin', { chatId: 'c3', pinned: true });
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('delivery-failed')).toBeNull();
    outbox.reconnected();
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
    expect(outbox.list()).toHaveLength(0);
  });

  it('discarding takes it off the row and out of the queue', async () => {
    vi.spyOn(sharedApi, 'renameChat').mockRejectedValue(
      new ApiError(400, 'x', { error: 'x', message: 'no' }),
    );
    render(<NotSentChanges lane="c2" />);
    await submitChange('chat.rename', { chatId: 'c2', name: 'n' });
    fireEvent.click(await screen.findByTestId('delivery-discard'));
    expect(screen.queryByTestId('not-sent-changes')).toBeNull();
    expect(outbox.list()).toHaveLength(0);
  });
});

describe('watchChangeNotices', () => {
  it('says what an archive stopped, once the server has taken it', () => {
    useUiStore.setState({ errors: [] });
    const off = watchChangeNotices();
    changeLanded.emit({
      name: 'chat.archive',
      body: { chatId: 'c1', archived: true },
      answer: {
        ok: true,
        cancelled: { turn: false, wake: null, goal: null, watches: 1, agents: 0 },
      },
      gone: false,
    });
    expect(useUiStore.getState().errors[0]).toMatchObject({
      level: 'ok',
      message: 'Archived',
      detail: 'Cancelled 1 running watch.',
    });
    off();
  });

  it('says nothing for an unarchive or an archive that stopped nothing', () => {
    useUiStore.setState({ errors: [] });
    const off = watchChangeNotices();
    changeLanded.emit({ name: 'chat.archive', body: { archived: false }, answer: {}, gone: false });
    changeLanded.emit({
      name: 'chat.archive',
      body: { archived: true },
      answer: { ok: true },
      gone: false,
    });
    expect(useUiStore.getState().errors).toEqual([]);
    off();
  });
});
