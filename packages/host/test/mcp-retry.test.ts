import { describe, expect, it } from 'vitest';
import { HostHttpError, withRetry } from '../src/mcp.js';

const fast = { sleep: async () => {}, baseDelayMs: 1 };
const offline = () =>
  new HostHttpError(503, JSON.stringify({ error: 'link_offline', message: 'x' }));

describe('withRetry', () => {
  it('waits out link_offline then succeeds', async () => {
    let n = 0;
    const r = await withRetry(async () => {
      if (++n < 6) throw offline();
      return 'ok';
    }, fast);
    expect(r).toBe('ok');
    expect(n).toBe(6);
  });

  it('gives up on link_offline after the budget, with the real error', async () => {
    let n = 0;
    await expect(
      withRetry(
        async () => {
          n++;
          throw offline();
        },
        { ...fast, linkOfflineBudgetMs: 5 },
      ),
    ).rejects.toThrow('link_offline');
    expect(n).toBeGreaterThan(1);
  });

  it('retries 5xx up to 3 times', async () => {
    let n = 0;
    await expect(
      withRetry(async () => {
        n++;
        throw new HostHttpError(500, 'boom');
      }, fast),
    ).rejects.toThrow('HTTP 500');
    expect(n).toBe(4);
  });

  it('retries a refused socket', async () => {
    let n = 0;
    const r = await withRetry(async () => {
      if (++n < 3) throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' });
      return 1;
    }, fast);
    expect(r).toBe(1);
  });

  it('does not retry 4xx, 504 or unknown errors', async () => {
    for (const e of [new HostHttpError(400, 'bad'), new HostHttpError(504, 't'), new Error('z')]) {
      let n = 0;
      await expect(
        withRetry(async () => {
          n++;
          throw e;
        }, fast),
      ).rejects.toBe(e);
      expect(n).toBe(1);
    }
  });
});
