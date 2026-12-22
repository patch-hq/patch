import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  usePresenceStore,
  usePreferencesStore,
  useBrowserWatch,
  useLinkDown,
  useOfflineLabel,
  offlineLabel,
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

describe('offlineLabel', () => {
  it('says nothing while the link is up', () => {
    expect(offlineLabel(false, true, null, false)).toBeNull();
    expect(offlineLabel(false, false, null, false)).toBeNull();
  });
  it('says Offline when the device has no internet, whatever else is known', () => {
    expect(offlineLabel(true, false, null, false)).toBe('Offline');
    expect(offlineLabel(true, false, { version: '1.2.3' }, false)).toBe('Offline');
  });
  it('says the restart the server announced, with its version when it gave one', () => {
    expect(offlineLabel(true, true, { version: null }, false)).toBe('Restarting');
    expect(offlineLabel(true, true, { version: '1.2.3' }, false)).toBe('Restarting into 1.2.3');
  });
  it('says the server cannot be reached when the device is online and nothing was announced', () => {
    expect(offlineLabel(true, true, null, true)).toBe('Can’t reach Patch');
  });
  it('says nothing while a redial is in flight and none has failed', () => {
    expect(offlineLabel(true, true, null, false)).toBeNull();
  });
});

describe('a resume from background', () => {
  afterEach(() =>
    usePresenceStore.setState({ connection: 'connecting', dialFailed: false, socketOpen: false }),
  );

  it('shows nothing when the dropped socket redials and connects, and a failed dial shows the line', () => {
    const view = mount(useOfflineLabel);
    const presence = usePresenceStore.getState();
    act(() => {
      presence.noteWsOpen('ws://x');
      presence.setConnection('connected');
    });
    act(() => {
      presence.noteWsClose({ code: 1006, reason: '', at: 1 });
      presence.setConnection('reconnecting');
    });
    expect(view.current()).toBeNull();
    act(() => {
      presence.noteWsOpen('ws://x');
      presence.setConnection('connected');
    });
    expect(view.current()).toBeNull();
    act(() => {
      presence.noteWsClose({ code: 1006, reason: '', at: 2 });
      presence.setConnection('reconnecting');
      presence.noteWsClose({ code: 1006, reason: '', at: 3 });
    });
    expect(view.current()).toBe('Can’t reach Patch');
    act(() => presence.noteWsOpen('ws://x'));
    expect(usePresenceStore.getState().dialFailed).toBe(false);
    view.unmount();
  });

  it('says Offline at once when the OS has no network', () => {
    const view = mount(useOfflineLabel);
    act(() => {
      usePresenceStore.getState().setConnection('reconnecting');
      usePresenceStore.getState().setHasInternet(false);
    });
    expect(view.current()).toBe('Offline');
    act(() => usePresenceStore.getState().setHasInternet(true));
    view.unmount();
  });
});

describe('useOfflineLabel', () => {
  afterEach(() => {
    usePresenceStore.setState({
      connection: 'connecting',
      hasInternet: true,
      restarting: null,
      dialFailed: false,
      socketOpen: false,
    });
    usePreferencesStore.setState({ preferences: null });
  });

  it('reads the label from the presence store', () => {
    const view = mount(useOfflineLabel);
    expect(view.current()).toBeNull();
    act(() => usePresenceStore.getState().setConnection('reconnecting'));
    expect(view.current()).toBeNull();
    act(() => usePresenceStore.getState().noteWsClose({ code: 1006, reason: '', at: 1 }));
    expect(view.current()).toBe('Can’t reach Patch');
    act(() => usePresenceStore.getState().setHasInternet(false));
    expect(view.current()).toBe('Offline');
    act(() => {
      usePresenceStore.getState().setHasInternet(true);
      usePresenceStore.getState().setRestarting({ version: '2.0.0', at: 1 });
    });
    expect(view.current()).toBe('Restarting into 2.0.0');
    view.unmount();
  });

  it('leaves the version out when hosts do not auto-update', () => {
    usePreferencesStore.setState({
      preferences: { autoUpdateHosts: false } as never,
    });
    usePresenceStore.setState({
      connection: 'reconnecting',
      restarting: { version: '2.0.0', at: 1 },
    });
    const view = mount(useOfflineLabel);
    expect(view.current()).toBe('Restarting');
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
