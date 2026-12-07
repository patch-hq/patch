import { describe, expect, it, vi } from 'vitest';
import { isConnectionFailure, transcribeWithRetry } from '../src/link/voiceRequests.js';

const logger = { warn: vi.fn() } as unknown as import('pino').Logger;

describe('transcribeWithRetry', () => {
  it('asks the same engine again when the request never reached it', async () => {
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce('hello there');
    await expect(transcribeWithRetry(run, logger, [0, 0])).resolves.toBe('hello there');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('never retries an answer from the engine', async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('HTTP 401'));
    await expect(transcribeWithRetry(run, logger, [0, 0])).rejects.toThrow('HTTP 401');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('gives up with the real error once the retries are spent', async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(transcribeWithRetry(run, logger, [0, 0])).rejects.toThrow('fetch failed');
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('reads connection failures from the cause code', () => {
    const e = Object.assign(new Error('socket'), { cause: { code: 'ECONNRESET' } });
    expect(isConnectionFailure(e)).toBe(true);
    expect(isConnectionFailure(new Error('bad audio'))).toBe(false);
  });
});
