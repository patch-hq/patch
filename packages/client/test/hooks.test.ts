import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  usePresenceStore,
  useBrowserWatch,
  useLinkDown,
  statusLine,
  useStatusLine,
  useNow,
  usePendingConfirm,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount<T>(hook: () => T): { current: () => T; unmount: () => void; rerender: () => void } {
  let value!: T;
  const Probe = (): null => {
    value = hook();
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe));
  });
  return {
    current: () => value,
    unmount: () => act(() => root.unmount()),
    rerender: () => act(() => root.update(createElement(Probe))),
  };
}

describe('useLinkDown', () => {
  it('is true while the link is down, not while the first connect is still starting', () => {
    const view = mount(useLinkDown);
    expect(view.current()).toBe(false);
    act(() => usePresenceStore.getState().setConnection('reconnecting'));
    expect(view.current()).toBe(true);
    act(() => usePresenceStore.getState().setConnection('connected'));
    expect(view.current()).toBe(false);
    view.unmount();
  });
});

const up = {
  connection: 'connected',
  hasInternet: true,
  updating: false,
  dialFailed: false,
} as const;
const down = { ...up, connection: 'reconnecting' } as const;
const away = (away: 'restarting' | 'offline') =>
  ({ state: 'idle', since: 0, away, awaySince: 1000, hostName: 'Studio' }) as never;

describe('statusLine', () => {
  it('says nothing while the link is up and the chat host is not away', () => {
    expect(statusLine(up, null)).toBeNull();
    expect(statusLine({ ...up, hasInternet: false }, null)).toBeNull();
  });
  it('says Offline when the device has no internet, whatever else is known', () => {
    expect(
      statusLine({ ...down, hasInternet: false, updating: true }, away('offline')),
    ).toMatchObject({
      kind: 'offline',
      text: 'Offline',
    });
  });
  it('says Updating for an announced server restart, with no version', () => {
    expect(statusLine({ ...down, updating: true, dialFailed: true }, null)).toEqual({
      kind: 'updating',
      text: 'Updating',
    });
  });
  it('says the server cannot be reached only once a dial has failed', () => {
    expect(statusLine({ ...down, dialFailed: true }, null)).toMatchObject({ kind: 'cant-reach' });
    expect(statusLine(down, null)).toBeNull();
    expect(statusLine({ ...up, connection: 'connecting' }, away('offline'))).toBeNull();
  });
  it('says Updating for a restarting chat host with the link up, in the same words', () => {
    expect(statusLine(up, away('restarting'))).toEqual({ kind: 'updating', text: 'Updating' });
  });
  it('names the host only when the open chat host is offline', () => {
    expect(statusLine(up, away('offline'))).toEqual({
      kind: 'host-offline',
      text: 'Studio is offline',
      hostName: 'Studio',
      lastSeenAt: 1000,
    });
  });
  it('lets a link that is not up win over the chat host', () => {
    expect(statusLine({ ...down, dialFailed: true }, away('offline'))).toMatchObject({
      kind: 'cant-reach',
    });
    expect(statusLine(down, away('offline'))).toBeNull();
  });
});

describe('useStatusLine', () => {
  afterEach(() =>
    usePresenceStore.setState({
      connection: 'connecting',
      hasInternet: true,
      updating: false,
      dialFailed: false,
    }),
  );

  it('reads the line from the presence store as the link changes', () => {
    const view = mount(() => useStatusLine(null));
    const presence = usePresenceStore.getState();
    expect(view.current()).toBeNull();
    act(() => presence.setConnection('reconnecting'));
    expect(view.current()).toBeNull();
    act(() => presence.setConnection('reconnecting', { dialFailed: true }));
    expect(view.current()?.kind).toBe('cant-reach');
    act(() => presence.setHasInternet(false));
    expect(view.current()?.kind).toBe('offline');
    act(() => {
      presence.setHasInternet(true);
      presence.setConnection('reconnecting', { dialFailed: true, updating: true });
    });
    expect(view.current()?.kind).toBe('updating');
    act(() => presence.setConnection('connected'));
    expect(view.current()).toBeNull();
    view.unmount();
  });
});

describe('usePendingConfirm', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (hostValue: { v: number }, onFail?: (v: number) => void) =>
    mount(() =>
      usePendingConfirm<number>({ settled: (v) => v === hostValue.v, timeoutMs: 1000, onFail }),
    );

  it('shows the requested value until the host agrees', () => {
    const host = { v: 1 };
    const view = make(host);
    expect(view.current().shown(host.v)).toBe(1);
    act(() => view.current().request(2));
    expect(view.current().pending).toBe(true);
    expect(view.current().shown(host.v)).toBe(2);
    host.v = 2;
    act(() => view.current().request(2));
    expect(view.current().pending).toBe(false);
    view.unmount();
  });

  it('reports a failure once when the host stays silent, and shows the host value again', () => {
    const onFail = vi.fn();
    const host = { v: 1 };
    const view = make(host, onFail);
    act(() => view.current().request(2));
    act(() => void vi.advanceTimersByTime(1000));
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail).toHaveBeenCalledWith(2);
    expect(view.current().shown(host.v)).toBe(1);
    view.unmount();
  });

  it('settles on an observed event and clears on demand', () => {
    const view = make({ v: 1 });
    act(() => view.current().request(2));
    act(() => view.current().observed());
    expect(view.current().pending).toBe(false);
    act(() => view.current().request(3));
    act(() => view.current().clear());
    expect(view.current().pending).toBe(false);
    act(() => void vi.advanceTimersByTime(5000));
    view.unmount();
  });

  it('fails quietly without an onFail handler', () => {
    const view = make({ v: 1 });
    act(() => view.current().request(2));
    act(() => void vi.advanceTimersByTime(1000));
    expect(view.current().pending).toBe(false);
    view.unmount();
  });
});

describe('useNow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('ticks while active and stops when it is not, or when unmounted', () => {
    let active = true;
    const view = mount(() => useNow(active, 500));
    expect(view.current()).toBe(1_000_000);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(view.current()).toBe(1_001_500);
    active = false;
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    const idle = mount(() => useNow(false));
    expect(vi.getTimerCount()).toBe(0);
    idle.unmount();
  });
});

describe('useBrowserWatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps a view open, renews it, re-tells a new size at once, and closes it', () => {
    const sent: Array<{ watch: boolean; viewport?: unknown; tabId?: string }> = [];
    const connection = { safeSend: (e: (typeof sent)[number]) => void sent.push(e) };
    let viewport: { width: number; height: number; scale: number } | null = null;
    let tabId: string | undefined;
    const view = mount(() =>
      useBrowserWatch(() => connection as never, 'c1', true, tabId, viewport),
    );
    expect(sent.map((e) => e.watch)).toEqual([true]);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(sent).toHaveLength(2);
    viewport = { width: 390, height: 800, scale: 2 };
    tabId = 't1';
    view.rerender();
    expect(sent.at(-1)).toMatchObject({ watch: true, tabId: 't1', viewport });
    view.unmount();
    expect(sent.at(-1)).toMatchObject({ watch: false });
    expect(sent.at(-1)).not.toHaveProperty('viewport');
    const off = mount(() => useBrowserWatch(() => null, 'c1', false, undefined, null));
    off.unmount();
  });
});
