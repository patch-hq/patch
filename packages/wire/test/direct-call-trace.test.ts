import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDirectCallTrace } from '../src/direct-call-trace.js';

describe('direct call trace', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('posts a call’s lines together after a short wait, under its call id', () => {
    const post = vi.fn().mockResolvedValue({});
    const trace = createDirectCallTrace(
      () => post,
      () => 7,
    );
    trace.record('chat-1', 'call-1', 'a');
    trace.record('chat-1', 'call-1', 'b');
    expect(post).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(post).toHaveBeenCalledWith('/api/voice/direct/timing', {
      chatId: 'chat-1',
      callId: 'call-1',
      lines: [
        { at: 7, line: 'a' },
        { at: 7, line: 'b' },
      ],
    });
  });

  it('posts the lines of one call before starting another’s', () => {
    const post = vi.fn().mockResolvedValue({});
    const trace = createDirectCallTrace(() => post);
    trace.record('chat-1', 'call-1', 'a');
    trace.record('chat-2', 'call-2', 'b');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).toMatchObject({ callId: 'call-1' });
    trace.flush();
    expect(post.mock.calls[1]?.[1]).toMatchObject({ callId: 'call-2' });
  });

  it('flushes at once when the batch is full, and not when there is nothing to send', () => {
    const post = vi.fn().mockResolvedValue({});
    const trace = createDirectCallTrace(() => post);
    trace.flush();
    expect(post).not.toHaveBeenCalled();
    for (let i = 0; i < 200; i++) trace.record('c', 'k', `line ${i}`);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
