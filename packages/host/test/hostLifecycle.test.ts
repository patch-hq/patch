import { describe, expect, it } from 'vitest';
import { createLifecycle } from '../src/hostLifecycle.js';

describe('hostLifecycle', () => {
  it('closes stages in order and finishes a stage before the next starts', async () => {
    const seen: string[] = [];
    const lc = createLifecycle({});
    lc.own('link', 'transport', () => void seen.push('link'));
    lc.own('whisper', 'engines', () => void seen.push('whisper'));
    lc.own('audio', 'edges', async () => {
      await new Promise((r) => setTimeout(r, 20));
      seen.push('audio');
    });
    lc.own('timer', 'work', () => void seen.push('timer'));
    await lc.close();
    expect(seen).toEqual(['timer', 'audio', 'whisper', 'link']);
  });

  it('runs one stage together, abandons an overrunning disposer and reports errors', async () => {
    const reports: string[] = [];
    const lc = createLifecycle({
      budgetMs: 30,
      log: (r) => reports.push(`${r.name}:${r.overran ? 'overran' : (r.error ?? 'ok')}`),
    });
    let fast = false;
    lc.own('stuck', 'work', () => new Promise(() => undefined));
    lc.own('bad', 'work', () => {
      throw new Error('boom');
    });
    lc.own('fast', 'work', () => {
      fast = true;
    });
    await lc.close();
    expect(fast).toBe(true);
    expect(reports.sort()).toEqual(['bad:boom', 'fast:ok', 'stuck:overran']);
  });

  it('close is idempotent and a late registration is refused', async () => {
    let n = 0;
    const lc = createLifecycle({});
    lc.own('x', 'work', () => void n++);
    await Promise.all([lc.close(), lc.close()]);
    expect(n).toBe(1);
    expect(() => lc.own('y', 'work', () => undefined)).toThrow(/after close/);
  });
});
