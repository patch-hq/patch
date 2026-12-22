import { describe, it, expect, vi } from 'vitest';
import { ApiError, answerPadEditor } from '../src/index.js';

const ask = { type: 'pad:send', id: 'care', batch: 'abcdef012345' };

describe('answerPadEditor', () => {
  it('tells an editor reporting its state that this surface sends', async () => {
    const send = vi.fn();
    expect(await answerPadEditor('care', { type: 'pad:state', id: 'care' }, send)).toEqual({
      type: 'pad:host',
      send: true,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the batch the editor names and says it was sent', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await answerPadEditor('care', ask, send)).toEqual({
      type: 'pad:sent',
      batch: 'abcdef012345',
      ok: true,
    });
    expect(send.mock.calls).toEqual([['care', 'abcdef012345']]);
  });

  it('passes on the status of a send the server refused', async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(409, 'nothing to send', null));
    expect(await answerPadEditor('care', ask, send)).toEqual({
      type: 'pad:sent',
      batch: 'abcdef012345',
      ok: false,
      status: 409,
      error: 'nothing to send',
    });
  });

  it('gives no status when the server never answered, so the editor asks again', async () => {
    const send = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await answerPadEditor('care', ask, send)).toEqual({
      type: 'pad:sent',
      batch: 'abcdef012345',
      ok: false,
      error: 'Failed to fetch',
    });
  });

  it('answers nothing to a send for another Pad, a send naming no batch, or any other message', () => {
    const send = vi.fn();
    for (const message of [
      { ...ask, id: 'other' },
      { type: 'pad:send', id: 'care' },
      { type: 'pad:send', id: 'care', batch: 7 },
      { type: 'pad:dictate', action: 'start' },
      'pad:send',
      null,
      undefined,
    ]) {
      expect(answerPadEditor('care', message, send)).toBeNull();
    }
    expect(send).not.toHaveBeenCalled();
  });
});
