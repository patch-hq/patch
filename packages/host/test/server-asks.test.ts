// The one owner of "this host asks the server and waits" (`server-asks.ts`): what an ask becomes when the link
// is down, when it drops, and when the answer is late, and the match of an answer to the ask that made it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_SERVER_PROTOCOL } from '@patch/wire';
import type { ServerAskFailures } from '../src/server-asks.js';
import { LEGACY_ANSWERS_BELOW_PROTOCOL } from '../src/server-asks-legacy.js';
import { serverAsksRig } from './helpers/server-asks.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const failures: ServerAskFailures = {
  offline: () => new Error('offline'),
  lost: () => new Error('lost'),
  timeout: (ms) => new Error(`timeout ${ms}`),
};

function setup(o: Parameters<typeof serverAsksRig>[0] = {}) {
  const rig = serverAsksRig(o);
  const ask = (
    a: Partial<Parameters<typeof rig.asks.ask>[0]> & { timeoutMs?: number | null } = {},
  ) =>
    rig.asks.ask({
      timeoutMs: 1_000,
      failures,
      frame: (requestId: string) => ({ type: 'timers.request', requestId }) as never,
      ...a,
    } as never) as Promise<{ type: string; requestId?: string }>;
  const answer = (requestId: string, extra = {}) =>
    rig.deliver({ type: 'timers.response', requestId, ok: true, message: 'm', ...extra });
  return { ...rig, ask, answer };
}

describe('an ask made while the link is down', () => {
  it('fails at once by default, sending nothing', async () => {
    const t = setup({ online: false });
    await expect(t.ask()).rejects.toThrow('offline');
    expect(t.sent).toEqual([]);
  });

  it('with `hold`, goes out when the link is back and is still bounded by its timeout', async () => {
    const t = setup({ online: false });
    const held = t.ask({ down: 'hold' });
    expect(t.sent).toHaveLength(1);
    t.setOnline(true);
    t.answer('req-1');
    await expect(held).resolves.toMatchObject({ type: 'timers.response' });

    const never = t.ask({ down: 'hold' });
    const failed = expect(never).rejects.toThrow('timeout 1000');
    await vi.advanceTimersByTimeAsync(1_001);
    await failed;
  });
});

describe('an ask the link drops under', () => {
  it('waits for the answer by default after an unexplained drop, which may arrive on the next link', async () => {
    const t = setup();
    const p = t.ask();
    t.drop();
    t.setOnline(true);
    t.answer('req-1');
    await expect(p).resolves.toMatchObject({ type: 'timers.response' });
  });

  it('still times out after such a drop', async () => {
    const t = setup();
    const p = t.ask();
    t.drop();
    const failed = expect(p).rejects.toThrow('timeout 1000');
    await vi.advanceTimersByTimeAsync(1_001);
    await failed;
  });

  it('with `drop: fail`, ends at once as lost', async () => {
    const t = setup();
    const p = t.ask({ drop: 'fail' });
    t.drop();
    await expect(p).rejects.toThrow('lost');
  });

  it('ends every ask at once when the server said it was restarting', async () => {
    const t = setup();
    const waits = t.ask();
    const fails = t.ask({ drop: 'fail' });
    t.drop('server-restart');
    await expect(waits).rejects.toThrow('lost');
    await expect(fails).rejects.toThrow('lost');
  });

  it('never sends an ask twice', async () => {
    const t = setup();
    void t.ask({ drop: 'fail' }).catch(() => undefined);
    t.drop();
    t.setOnline(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.sent).toHaveLength(1);
  });
});

describe('matching an answer to its ask', () => {
  it('gives each ask its own answer, whatever order they come in', async () => {
    const t = setup();
    const a = t.ask();
    const b = t.ask();
    t.answer('req-2', { message: 'two' });
    t.answer('req-1', { message: 'one' });
    await expect(a).resolves.toMatchObject({ message: 'one' });
    await expect(b).resolves.toMatchObject({ message: 'two' });
  });

  it('ignores an answer of a type the request is not paired with, one with no waiting ask, and a repeat', async () => {
    const t = setup();
    const p = t.ask();
    t.deliver({ type: 'screens.response', requestId: 'req-1', ok: true, message: 'x' });
    t.answer('nobody');
    t.answer('req-1', { message: 'first' });
    t.answer('req-1', { message: 'again' });
    await expect(p).resolves.toMatchObject({ message: 'first' });
  });

  it('times out only the ask that expired, with its own words', async () => {
    const t = setup();
    const slow = t.ask({ timeoutMs: 100 });
    const kept = t.ask({ timeoutMs: 10_000 });
    const failed = expect(slow).rejects.toThrow('timeout 100');
    await vi.advanceTimersByTimeAsync(101);
    await failed;
    t.answer('req-2');
    await expect(kept).resolves.toMatchObject({ type: 'timers.response' });
  });

  it('with no timeout, waits as long as the answer takes', async () => {
    const t = setup();
    const p = t.ask({ timeoutMs: null });
    await vi.advanceTimersByTimeAsync(3_600_000);
    t.answer('req-1');
    await expect(p).resolves.toMatchObject({ type: 'timers.response' });
  });

  it('aborting drops the ask at once, with the reason', async () => {
    const t = setup();
    const stop = new AbortController();
    const p = t.ask({ signal: stop.signal });
    stop.abort(new Error('shutting down'));
    await expect(p).rejects.toThrow('shutting down');
  });
});

// A server below protocol 28 answers a list without its request id.
describe('answers from a server below protocol 28', () => {
  const list = (sourceChatId: string) => (requestId: string) =>
    ({ type: 'patch.list_chats.request', requestId, sourceChatId }) as never;
  const page = (sourceChatId: string, tag: string) => ({
    type: 'patch.list_chats.response',
    sourceChatId,
    chats: [],
    tag,
  });

  it('are given to the oldest ask for the same chat, and say they came without an id', async () => {
    const t = setup();
    const without: string[] = [];
    const legacy = (chat: string, tag: string) => ({
      sourceChatId: chat,
      answeredWithoutId: () => void without.push(tag),
    });
    const first = t.ask({ frame: list('c1'), legacy: legacy('c1', 'first') });
    const second = t.ask({ frame: list('c1'), legacy: legacy('c1', 'second') });
    const other = t.ask({ frame: list('c2'), legacy: legacy('c2', 'other') });
    t.deliver(page('c1', 'a'));
    t.deliver(page('c2', 'b'));
    t.deliver(page('c1', 'c'));
    await expect(first).resolves.toMatchObject({ tag: 'a' });
    await expect(other).resolves.toMatchObject({ tag: 'b' });
    await expect(second).resolves.toMatchObject({ tag: 'c' });
    expect(without).toEqual(['first', 'other', 'second']);
  });

  it('are ignored once their ask is over, so a late one does not settle the next', async () => {
    const t = setup();
    const noop = { sourceChatId: 'c1', answeredWithoutId: () => undefined };
    const expired = t.ask({ frame: list('c1'), timeoutMs: 10, legacy: noop });
    const failed = expect(expired).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(11);
    await failed;
    const next = t.ask({ frame: list('c1'), legacy: noop });
    t.deliver({ ...page('c1', 'x'), requestId: 'req-2' });
    await expect(next).resolves.toMatchObject({ tag: 'x' });
  });

  it('go when the server minimum reaches protocol 28: delete server-asks-legacy.ts and `legacy`', () => {
    expect(MIN_SERVER_PROTOCOL).toBeLessThan(LEGACY_ANSWERS_BELOW_PROTOCOL);
  });
});
