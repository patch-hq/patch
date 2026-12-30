// A filter is someone's stored expression: it must not be able to stop the
// server, however it is written (spec/08 § Filter).

import { describe, it, expect } from 'vitest';
import {
  evaluateFilter,
  filterSyntaxError,
  FilterError,
  FILTER_EVALUATION_MS,
  FILTER_MAX_WAITING,
} from '../src/jobs/filter.js';

// Tail-call optimised by JSONata, so it never returns and never yields.
const HANGS = '($f := function($n){ $f($n + 1) }; $f(0))';
const DOUBLES = '($f := function($a){ $f($append($a, $a)) }; $f([1,2,3,4,5,6,7,8]))';
// Its last allocation is far past the thread's bound, which ends the whole process it is in.
const QUADRUPLES =
  '($f := function($a){ $f($append($append($a, $a), $append($a, $a))) }; $f([1,2,3,4,5,6,7,8]))';

describe('filter bounds', () => {
  // First, while no evaluator runs yet: a running one takes the first slow filter before the rest are waiting.
  it('holds a filter up by no more than one evaluation of another that a sender made slow', async () => {
    let stopped = 0;
    const slow = Array.from({ length: 6 }, () =>
      evaluateFilter(HANGS, {}).catch(() => (stopped += 1)),
    );
    expect(await evaluateFilter('payload.n = 3', { payload: { n: 3 } })).toBe(true);
    expect(stopped).toBeLessThanOrEqual(1);
    await Promise.all(slow);
  }, 20_000);

  it('stops a filter that never returns, with the event loop free meanwhile, and evaluates the next', async () => {
    // Warm: the thread's start is not part of the bound.
    expect(await evaluateFilter('payload.n = 1', { payload: { n: 1 } })).toBe(true);
    let ticks = 0;
    const ticker = setInterval(() => (ticks += 1), 20);
    const started = Date.now();
    const err = await evaluateFilter(HANGS, {}).catch((e: unknown) => e);
    clearInterval(ticker);
    expect(err).toBeInstanceOf(FilterError);
    expect((err as FilterError).message).toMatch(/took longer than \d+ ms/);
    expect(Date.now() - started).toBeLessThan(FILTER_EVALUATION_MS + 1500);
    expect(ticks).toBeGreaterThan(5);
    expect(await evaluateFilter('payload.n = 2', { payload: { n: 2 } })).toBe(true);
  }, 20_000);

  it.each([
    ['doubles', DOUBLES],
    ['quadruples', QUADRUPLES],
  ])(
    'stops a filter that %s, without the server growing with it',
    async (_, grows) => {
      const before = process.memoryUsage().heapUsed;
      const err = await evaluateFilter(grows, {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FilterError);
      expect((err as FilterError).message).toMatch(/more memory than|took longer than/);
      expect(process.memoryUsage().heapUsed - before).toBeLessThan(64 * 1024 * 1024);
      expect(await evaluateFilter('1 = 1', {})).toBe(true);
    },
    20_000,
  );

  it('refuses, with a reason, a filter past what may wait behind a stuck one', async () => {
    const all = [
      evaluateFilter(HANGS, {}),
      ...Array.from({ length: FILTER_MAX_WAITING + 1 }, () => evaluateFilter('1 = 1', {})),
    ].map((p) => p.catch((e: unknown) => e));
    const results = await Promise.all(all);
    expect((results[0] as FilterError).message).toMatch(/took longer/);
    expect((results.at(-1) as FilterError).message).toMatch(
      /too many events are waiting for this filter/,
    );
    // Everything that did wait was evaluated once the stuck one was stopped.
    expect(results.slice(1, -1).every((r) => r === true)).toBe(true);
  }, 20_000);

  it('still says what is wrong with a filter that does not parse', async () => {
    expect(filterSyntaxError('payload.a = 1')).toBeNull();
    expect(filterSyntaxError('this is }} not jsonata')).toMatch(/\S/);
    const err = await evaluateFilter('this is }} not jsonata', {}).catch((e: unknown) => e);
    expect((err as FilterError).message).toMatch(/^failed to parse JSONata: /);
  });
});
