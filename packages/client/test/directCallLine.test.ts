import { describe, expect, it, vi } from 'vitest';
import type { ReadingAt } from '@patch/wire/direct-call-runtime';
import { announceDirectCall, directLineOf, reportDirectReading } from '../src/index.js';

describe('directLineOf', () => {
  it('is null with no line, and adds the chat once the call is set up', () => {
    expect(directLineOf(null, { callId: 'c', chatId: 'x' })).toBeNull();
    expect(directLineOf({ callId: 'c' }, null)).toEqual({ callId: 'c' });
    expect(directLineOf({ callId: 'c' }, { callId: 'other', chatId: 'x' })).toEqual({
      callId: 'c',
    });
    expect(directLineOf({ callId: 'c' }, { callId: 'c', chatId: 'x' })).toEqual({
      callId: 'c',
      chatId: 'x',
    });
  });
});

describe('telling the host about a call', () => {
  const spec = { callId: 'c', chatId: 'x' };

  it('announces the line with the call and chat', async () => {
    const post = vi.fn().mockResolvedValue(undefined);
    await announceDirectCall(post, spec);
    expect(post).toHaveBeenCalledWith('/api/voice/direct/start', { chatId: 'x', callId: 'c' });
  });

  it('logs rather than throws when the host cannot be told', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await announceDirectCall(vi.fn().mockRejectedValue(new Error('down')), spec);
    expect(err).toHaveBeenCalledWith('call record:', 'down');
    err.mockRestore();
  });

  it('remembers and reports where reading carries on', async () => {
    const post = vi.fn().mockResolvedValue(undefined);
    const call: typeof spec & { readFrom?: ReadingAt } = { ...spec };
    const at = { seq: 4 } as unknown as ReadingAt;
    reportDirectReading(post, call, at);
    expect(call.readFrom).toBe(at);
    expect(post).toHaveBeenCalledWith('/api/voice/direct/reading', {
      chatId: 'x',
      callId: 'c',
      seq: 4,
    });
  });

  it('logs when reading cannot be reported', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportDirectReading(vi.fn().mockRejectedValue(new Error('down')), { ...spec }, {} as never);
    await vi.waitFor(() => expect(err).toHaveBeenCalledWith('call reading:', 'down'));
    err.mockRestore();
  });
});
