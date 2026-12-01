// A consumer that leaves the loop early (a subagent's `result`, or a throw
// while handling an envelope) must close the provider's stream. The wrappers
// used to stop at their own `finally`, so the source's clean-up never ran and
// each such turn kept its SDK query and durable runner held.

import { describe, it, expect } from 'vitest';
import { untilAborted } from '../src/untilAborted.js';
import { withLimitStall } from '../src/limitStall.js';
import type { SdkEnvelope } from '../src/sdkBackend.js';

const tick = () => new Promise((r) => setTimeout(r, 10));

function source(closed: { value: boolean }): AsyncGenerator<SdkEnvelope> {
  return (async function* () {
    try {
      yield { type: 'assistant', content: 'one', sessionId: 's' } as SdkEnvelope;
      yield { type: 'result', sessionId: 's' } as SdkEnvelope;
      // The provider's process stays up: the stream does not end by itself.
      await new Promise(() => undefined);
    } finally {
      closed.value = true;
    }
  })();
}

describe('stream wrappers close their source when the consumer leaves early', () => {
  it('untilAborted closes the source on break', async () => {
    const closed = { value: false };
    for await (const env of untilAborted(source(closed), new AbortController().signal)) {
      if (env.type === 'result') break;
    }
    await tick();
    expect(closed.value).toBe(true);
  });

  it('withLimitStall closes the source on break', async () => {
    const closed = { value: false };
    for await (const env of withLimitStall(source(closed), 1000)) {
      if (env.type === 'result') break;
    }
    await tick();
    expect(closed.value).toBe(true);
  });

  it('the two together close the source when the consumer throws', async () => {
    const closed = { value: false };
    await expect(
      (async () => {
        for await (const env of untilAborted(
          withLimitStall(source(closed), 1000),
          new AbortController().signal,
        )) {
          if (env.type === 'assistant') throw new Error('handler failed');
        }
      })(),
    ).rejects.toThrow('handler failed');
    await tick();
    expect(closed.value).toBe(true);
  });

  it('a source that ends by itself is not closed a second time', async () => {
    let returns = 0;
    const items: SdkEnvelope[] = [{ type: 'result', sessionId: 's' } as SdkEnvelope];
    const src: AsyncIterable<SdkEnvelope> = {
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next: async () =>
            i < items.length
              ? { done: false as const, value: items[i++]! }
              : { done: true as const, value: undefined },
          return: async () => {
            returns += 1;
            return { done: true as const, value: undefined };
          },
        };
      },
    };
    const seen: string[] = [];
    for await (const env of untilAborted(withLimitStall(src, 1000), new AbortController().signal)) {
      seen.push(env.type);
    }
    await tick();
    expect(seen).toEqual(['result']);
    expect(returns).toBe(0);
  });
});
