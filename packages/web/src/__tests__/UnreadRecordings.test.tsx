import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { keepUnread, useUnreadReads } from '@patch/client';
import { UnreadRecordings } from '../components/UnreadRecordings.js';

afterEach(() => {
  cleanup();
  useUnreadReads.setState({ reads: {} });
});

describe('UnreadRecordings', () => {
  it('draws nothing when every recording is read', () => {
    render(<UnreadRecordings />);
    expect(screen.queryByTestId('unread-recordings')).toBeNull();
  });

  it('a recording waiting for a host says so, with no Retry, and Discard works', () => {
    const discard = vi.fn();
    keepUnread({
      id: 'a',
      label: 'Chat',
      target: 'c1',
      state: { kind: 'waiting' },
      retry: vi.fn(),
      discard,
    });
    render(<UnreadRecordings />);
    expect(screen.getByTestId('unread-recording').textContent).toContain('Waiting for a host');
    expect(screen.queryByText('Retry')).toBeNull();
    fireEvent.click(screen.getByText('Discard'));
    expect(discard).toHaveBeenCalled();
  });

  it('a refusal says its title and why, with Retry and Discard', () => {
    const retry = vi.fn();
    keepUnread({
      id: 'b',
      label: 'Chat',
      target: 'c1',
      state: {
        kind: 'refused',
        sentence: 'Recording not read',
        detail: 'the transcriber is not answering',
      },
      retry,
      discard: vi.fn(),
    });
    render(<UnreadRecordings />);
    expect(screen.getByTestId('unread-recording').textContent).toContain('Recording not read');
    expect(screen.getByTestId('unread-reason').textContent).toContain(
      'the transcriber is not answering',
    );
    fireEvent.click(screen.getByText('Retry'));
    expect(retry).toHaveBeenCalled();
  });
});
