import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noAnswer } from '../src/rest/hold.js';
import {
  clearDeviceCopies,
  configureClient,
  deviceCopy,
  hostNameOf,
  hostsCopy,
  restoreHostsFromCopy,
  usePresenceStore,
} from '../src/index.js';
import { memory, platformBase } from './memory.js';

beforeEach(() => {
  configureClient({ ...platformBase });
  clearDeviceCopies();
});

describe('a device copy', () => {
  it('is served from the device before the server has answered, and survives a restart', async () => {
    await deviceCopy('jobs', async () => ['a']).refresh();
    vi.resetModules();
    const launched = await import('../src/index.js');
    launched.configureClient({ ...platformBase });
    const copy = launched.deviceCopy('jobs', () => new Promise<string[]>(() => undefined));
    expect(copy.use.getState().value).toEqual(['a']);
  });

  it('keeps the last good value when a refresh is refused, and says so beside it', async () => {
    let answer: () => Promise<string[]> = async () => ['good'];
    const copy = deviceCopy('jobs', () => answer());
    await copy.refresh();
    answer = async () => Promise.reject(new Error('HTTP 500'));
    await copy.refresh();
    expect(copy.use.getState()).toMatchObject({
      value: ['good'],
      error: 'HTTP 500',
      since: null,
    });
    answer = async () => [];
    await copy.refresh();
    expect(copy.use.getState()).toMatchObject({ value: [], error: null });
  });

  it('asks once for refreshes that overlap', async () => {
    const load = vi.fn(async () => 1);
    const copy = deviceCopy('n', load);
    await Promise.all([copy.refresh(), copy.refresh(), copy.refresh()]);
    expect(load).toHaveBeenCalledOnce();
  });

  it('reports a stored value it cannot read and drops it', () => {
    memory.set('copy/bad', '{nope');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(deviceCopy('bad', async () => 1).use.getState().value).toBeUndefined();
    expect(error).toHaveBeenCalled();
    expect(memory.has('copy/bad')).toBe(false);
  });
});

describe('host names on a cold start', () => {
  it('are restored from the device copy before the server greets', () => {
    hostsCopy().set([
      { hostId: 'h1', online: true, lastSeenAt: 1, accounts: [], registeredName: 'Studio' },
    ] as never);
    usePresenceStore.getState().setHosts([]);
    restoreHostsFromCopy();
    expect(hostNameOf(usePresenceStore.getState().hosts['h1'])).toBe('Studio');
  });
});

describe('a load that does not settle', () => {
  const never = (): Promise<string> => new Promise(() => undefined);

  it('says when it began, and nothing once it has settled', async () => {
    let answer!: (v: string) => void;
    const copy = deviceCopy('n', () => new Promise<string>((r) => (answer = r)));
    const done = copy.refresh();
    expect(copy.use.getState().since).toEqual(expect.any(Number));
    answer('a');
    await done;
    expect(copy.use.getState()).toMatchObject({ value: 'a', since: null });
  });

  it('is replaced by Retry: the old ask is cancelled, and its late answer writes nothing', async () => {
    const signals: AbortSignal[] = [];
    const late: ((v: string) => void)[] = [];
    let asks = 0;
    const copy = deviceCopy('n', (signal) => {
      signals.push(signal);
      return asks++ === 0 ? new Promise<string>((r) => late.push(r)) : Promise.resolve('fresh');
    });
    void copy.refresh();
    await copy.retry();
    expect(signals[0]!.aborted).toBe(true);
    expect(copy.use.getState()).toMatchObject({ value: 'fresh', since: null });
    late[0]!('stale');
    await Promise.resolve();
    expect(copy.use.getState().value).toBe('fresh');
  });

  it('does not wedge the copy: a refresh after Retry asks again', async () => {
    let asks = 0;
    const copy = deviceCopy('n', () => (asks++ === 0 ? never() : Promise.resolve('ok')));
    void copy.refresh();
    await copy.retry();
    await copy.refresh();
    expect(asks).toBe(3);
  });

  it('is cancelled at sign-out, and a late answer is written nowhere', async () => {
    let signal!: AbortSignal;
    let answer!: (v: string) => void;
    const copy = deviceCopy('n', (s) => {
      signal = s;
      return new Promise<string>((r) => (answer = r));
    });
    const done = copy.refresh();
    clearDeviceCopies();
    expect(signal.aborted).toBe(true);
    answer('of the account that left');
    await done;
    expect(copy.use.getState().value).toBeUndefined();
    expect(memory.has('copy/n')).toBe(false);
  });
});

describe('a load that got no answer', () => {
  const unanswered = (): Promise<never> => Promise.reject(noAnswer(new Error('no answer')));
  const link = (s: 'connected' | 'reconnecting'): void =>
    usePresenceStore.getState().setConnection(s);

  beforeEach(() => link('connected'));

  async function failed(key: string, listened: boolean, load = vi.fn(unanswered)) {
    const copy = deviceCopy(key, load);
    await copy.refresh();
    return { load, off: listened ? copy.use.subscribe(() => undefined) : () => undefined };
  }

  it('is asked again once when the link returns, by the screens that are still listening', async () => {
    const here = await Promise.all(Array.from({ length: 5 }, (_, i) => failed(`here${i}`, true)));
    const gone = await Promise.all(Array.from({ length: 5 }, (_, i) => failed(`gone${i}`, false)));
    link('reconnecting');
    link('connected');
    await vi.waitFor(() => here.forEach((h) => expect(h.load).toHaveBeenCalledTimes(2)));
    gone.forEach((g) => expect(g.load).toHaveBeenCalledTimes(1));
    link('reconnecting');
    link('connected');
    await new Promise((r) => setTimeout(r, 5));
    here.forEach((h) => expect(h.load).toHaveBeenCalledTimes(2));
    here.forEach((h) => h.off());
  });

  it('is not asked again for an answer that was a refusal', async () => {
    const load = vi.fn(() => Promise.reject(new Error('HTTP 500')));
    const { off } = await failed('refused', true, load);
    link('reconnecting');
    link('connected');
    await new Promise((r) => setTimeout(r, 5));
    expect(load).toHaveBeenCalledTimes(1);
    off();
  });
});
