import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import {
  useApplyHostUpdates,
  useAutoUpdateHosts,
  useHostUpdateNotice,
  usePresenceStore,
  usePreferencesStore,
} from '../src/index.js';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(
  notice: { hostIds: string[]; updateServer: boolean },
  send: Parameters<typeof useApplyHostUpdates>[1],
): { now: () => ReturnType<typeof useApplyHostUpdates> } {
  let seen!: ReturnType<typeof useApplyHostUpdates>;
  const Probe = (): null => {
    seen = useApplyHostUpdates(notice, send);
    return null;
  };
  act(() => void create(createElement(Probe)));
  return { now: () => seen };
}

describe('useApplyHostUpdates', () => {
  it('asks each host, then the server, and stays busy', async () => {
    const send = { updateHost: vi.fn(), updateAll: vi.fn(async () => ({})) };
    const h = mount({ hostIds: ['a', 'b'], updateServer: true }, send);
    await act(async () => h.now().apply());
    expect(send.updateHost.mock.calls).toEqual([['a'], ['b']]);
    expect(send.updateAll).toHaveBeenCalledTimes(1);
    expect(h.now().busy).toBe(true);
    expect(h.now().failure).toBeNull();
  });

  it('leaves the server alone when only hosts are named', async () => {
    const send = { updateHost: vi.fn(), updateAll: vi.fn(async () => ({})) };
    const h = mount({ hostIds: ['a'], updateServer: false }, send);
    await act(async () => h.now().apply());
    expect(send.updateAll).not.toHaveBeenCalled();
    expect(h.now().busy).toBe(false);
  });

  it('reports why the server update failed and frees the button', async () => {
    const send = {
      updateHost: vi.fn(),
      updateAll: vi.fn(async () => Promise.reject(new Error('boom'))),
    };
    const h = mount({ hostIds: [], updateServer: true }, send);
    await act(async () => h.now().apply());
    expect(h.now()).toMatchObject({ busy: false, failure: 'boom' });
  });

  it('reports a non-Error rejection as its text', async () => {
    const send = { updateHost: vi.fn(), updateAll: vi.fn(async () => Promise.reject('no')) };
    const h = mount({ hostIds: [], updateServer: true }, send);
    await act(async () => h.now().apply());
    expect(h.now().failure).toBe('no');
  });
});

describe('useHostUpdateNotice', () => {
  const read = <T>(hook: () => T): T => {
    let seen!: T;
    const Probe = (): null => {
      seen = hook();
      return null;
    };
    act(() => void create(createElement(Probe)));
    return seen;
  };
  const behind = (hostId: string): never =>
    ({
      hostId,
      host: {
        hostName: 'Mac',
        compat: { state: 'too_new', current: '1.0.1', required: '1.0.2', remedy: 'update_server' },
      },
    }) as never;

  it('treats an unset auto-update preference as on', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    expect(read(useAutoUpdateHosts)).toBe(true);
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, autoUpdateHosts: false },
    });
    expect(read(useAutoUpdateHosts)).toBe(false);
  });

  it('names a gap only when hosts do not update themselves, and always omits a silent host', () => {
    usePresenceStore.setState({
      hosts: { h1: behind('h1'), h2: { hostId: 'h2', host: null } as never },
    });
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    expect(read(useHostUpdateNotice)).toBeUndefined();
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, autoUpdateHosts: false },
    });
    expect(read(useHostUpdateNotice)).toMatchObject({ hostIds: [], updateServer: true });
  });
});
