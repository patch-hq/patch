// The one line under a message this device has not finished sending (spec/12 § Host-offline UX).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { outbox, type DeliveryState } from '@patch/client';
import { DeliveryLine } from '../chat/timeline/DeliveryStatus.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const state = (s: Partial<DeliveryState>): DeliveryState => ({
  phase: 'waiting',
  line: null,
  detail: null,
  upload: null,
  retryable: true,
  ...s,
});

const draw = (s: DeliveryState) => render(<DeliveryLine chatId="c1" localId="L1" state={s} />);

describe('DeliveryLine', () => {
  it('says what a held message waits for, once', () => {
    draw(state({ line: 'Sends when Mac is back' }));
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent(
      /^Sends when Mac is backRetry$/,
    );
  });

  it('says it sends after the message above with nothing to press', () => {
    draw(state({ line: 'Sends after the message above', retryable: false }));
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent(
      /^Sends after the message above$/,
    );
    expect(screen.queryByTestId('delivery-retry-now')).toBeNull();
  });

  it('says Sending… with Retry, and Retry sends it again under its own id', () => {
    vi.spyOn(outbox, 'get').mockReturnValue({ localId: 'L1' } as never);
    const again = vi.spyOn(outbox, 'retry').mockImplementation(() => undefined as never);
    draw(state({ phase: 'sending', line: 'Sending…' }));
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent(/^Sending…Retry$/);
    expect(screen.queryByTestId('delivery-pending-icon')).toBeNull();
    fireEvent.click(screen.getByTestId('delivery-retry-now'));
    fireEvent.click(screen.getByTestId('delivery-retry-now'));
    expect(again).toHaveBeenCalledTimes(2);
    expect(again).toHaveBeenCalledWith('c1', 'L1');
  });

  it('says nothing while the message is on its way for under a second, or delivered', () => {
    for (const phase of ['sending', 'delivered'] as const) {
      const { container } = draw(state({ phase }));
      expect(container.firstChild).toBeNull();
      cleanup();
    }
  });

  it('shows upload progress, and a failed upload with Retry and Discard', () => {
    const retry = vi.spyOn(outbox, 'retry').mockImplementation(() => undefined as never);
    const discard = vi.spyOn(outbox, 'discard').mockImplementation(() => undefined as never);
    const { unmount } = draw(
      state({ phase: 'uploading', upload: { done: 1, total: 3, failed: false, percent: 33 } }),
    );
    expect(screen.getByTestId('upload-status')).toHaveTextContent('Uploading 33%');
    unmount();
    draw(
      state({
        phase: 'notSent',
        line: 'x',
        upload: { done: 1, total: 3, failed: true, percent: 33 },
      }),
    );
    expect(screen.getByTestId('upload-status')).toHaveTextContent('Not uploaded');
    fireEvent.click(screen.getByTestId('upload-retry'));
    fireEvent.click(screen.getByTestId('upload-discard'));
    expect(retry).toHaveBeenCalledWith('c1', 'L1');
    expect(discard).toHaveBeenCalledWith('c1', 'L1');
  });

  it('says an hour that ran out after the send was not confirmed, with Send again and Discard', () => {
    draw(state({ phase: 'notSent', line: 'Not confirmed within an hour' }));
    expect(screen.getByTestId('delivery-failed')).toHaveTextContent(
      /^Not confirmed within an hourSend againDiscard$/,
    );
  });

  it('shows why a message was not sent, with the server’s words under Details', () => {
    draw(state({ phase: 'notSent', line: 'Not sent: Host refused', detail: 'chat is locked' }));
    expect(screen.getByTestId('delivery-failed')).toHaveTextContent('Not sent: Host refused');
    expect(screen.getByTestId('delivery-retry')).toHaveTextContent('Send again');
    expect(screen.getByTestId('delivery-discard')).toHaveTextContent('Discard');
    expect(screen.getByTestId('delivery-details')).toHaveTextContent('chat is locked');
  });
});
