import { describe, it, expect } from 'vitest';
import { isNotReached, signalLinkBack, whenReached } from '../src/not-reached.js';

describe('isNotReached', () => {
  it.each([
    new TypeError('Network request failed'),
    new TypeError('fetch failed'),
    new TypeError('Failed to fetch'),
    new TypeError('Load failed'),
    new Error(
      'fetch failed: java.net.UnknownHostException: Unable to resolve host "patch.example"',
    ),
    new Error('connect ECONNREFUSED 127.0.0.1:80'),
    new Error('read ECONNRESET'),
    new Error('SSL handshake aborted'),
  ])('%s is not reached', (e) => expect(isNotReached(e)).toBe(true));

  it('an answered request is never not-reached', () => {
    expect(isNotReached(Object.assign(new Error('fetch failed'), { status: 502 }))).toBe(false);
    expect(isNotReached(Object.assign(new Error('internal'), { status: 500 }))).toBe(false);
  });

  it('other errors are not', () => {
    expect(isNotReached(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(
      false,
    );
    expect(isNotReached(new Error('boom'))).toBe(false);
    expect(isNotReached('fetch failed')).toBe(false);
    expect(isNotReached(null)).toBe(false);
  });
});

describe('whenReached', () => {
  it('waits for the link, then runs again', async () => {
    const run = vi_fn([new TypeError('Network request failed'), 'ok']);
    const p = whenReached(run.fn);
    await Promise.resolve();
    await Promise.resolve();
    expect(run.calls()).toBe(1);
    signalLinkBack();
    await expect(p).resolves.toBe('ok');
    expect(run.calls()).toBe(2);
  });

  it('throws any other error at once', async () => {
    const run = vi_fn([Object.assign(new Error('internal'), { status: 500 })]);
    await expect(whenReached(run.fn)).rejects.toThrow('internal');
    expect(run.calls()).toBe(1);
  });
});

function vi_fn(steps: Array<Error | string>) {
  let n = 0;
  return {
    calls: () => n,
    fn: async () => {
      const s = steps[n++]!;
      if (s instanceof Error) throw s;
      return s;
    },
  };
}
