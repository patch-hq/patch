// The model catalogue is live, per host, and never falls back to a list that may be stale.

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  getModelCatalog,
  loadModels,
  refreshModelsForHost,
  resetModelCatalog,
  setModelCatalog,
  subscribeModelCatalog,
  useHostModels,
  usePresenceStore,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = Awaited<ReturnType<typeof api.models>>;
const model = (id: string) => ({ id, label: id.toUpperCase() });

/** One pending `api.models` call per host, answered by hand. */
function pendingModels(): Map<string, (a: Answer) => void> {
  const pending = new Map<string, (a: Answer) => void>();
  vi.spyOn(api, 'models').mockImplementation(
    (host) => new Promise<Answer>((resolve) => pending.set(host, resolve)),
  );
  return pending;
}

beforeEach(resetModelCatalog);
afterEach(() => vi.restoreAllMocks());

describe('model catalogue', () => {
  it('starts empty: there is no baked-in list to go stale', () => {
    expect(getModelCatalog()).toEqual({ models: [], status: 'idle' });
  });

  it('loads the host list, keeps a failed backend visible and tells subscribers', async () => {
    vi.spyOn(api, 'models').mockResolvedValue({
      models: [model('a')],
      errors: [{ backend: 'claude', code: 'upstream', message: 'HTTP 401' }],
      fetchedAt: '2026-08-03T09:00:00.000Z',
    });
    const seen: string[] = [];
    const unsub = subscribeModelCatalog(() => seen.push(getModelCatalog().status));
    await loadModels('h1');
    unsub();
    expect(seen).toEqual(['loading', 'ready']);
    expect(getModelCatalog()).toMatchObject({
      status: 'ready',
      models: [model('a')],
      backendErrors: [{ backend: 'claude', code: 'upstream', message: 'HTTP 401' }],
      fetchedAt: '2026-08-03T09:00:00.000Z',
    });
    expect(api.models).toHaveBeenCalledWith('h1');
  });

  it('shows a failure instead of a stale list, with the message or the thrown value', async () => {
    vi.spyOn(api, 'models').mockRejectedValueOnce(new Error('daemon_timeout'));
    await loadModels('h1');
    expect(getModelCatalog()).toMatchObject({
      status: 'error',
      models: [],
      error: 'daemon_timeout',
    });
    vi.spyOn(api, 'models').mockRejectedValueOnce('boom');
    await loadModels('h1', true);
    expect(getModelCatalog().error).toBe('boom');
  });

  it('refuses to ask without a host', async () => {
    const asked = vi.spyOn(api, 'models');
    await loadModels(null);
    expect(asked).not.toHaveBeenCalled();
    expect(getModelCatalog()).toMatchObject({ status: 'error', error: 'no_machine_chosen' });
  });

  it('does not ask again for a loaded host unless forced, but does for another host', async () => {
    const asked = vi.spyOn(api, 'models').mockResolvedValue({ models: [model('m')] });
    await loadModels('a');
    await loadModels('a');
    expect(asked).toHaveBeenCalledTimes(1);
    await loadModels('a', true);
    await loadModels('b');
    expect(asked.mock.calls.map((c) => c[0])).toEqual(['a', 'a', 'b']);
  });

  it('ignores a slower answer for a host that is no longer current', async () => {
    const pending = pendingModels();
    const a = loadModels('a', true);
    const b = loadModels('b');
    pending.get('b')?.({ models: [model('b-model')] });
    await b;
    pending.get('a')?.({ models: [model('a-model')] });
    await a;
    expect(getModelCatalog().models.map((m) => m.id)).toEqual(['b-model']);
  });

  it("does not let a superseded answer or failure touch the current host's request", async () => {
    const pending = pendingModels();
    const a = loadModels('a', true);
    const b = loadModels('b');
    pending.get('a')?.({ models: [model('a-model')] });
    await a;
    expect(getModelCatalog().status).toBe('loading');
    void loadModels('b', true);
    expect(api.models).toHaveBeenCalledTimes(2);
    pending.get('b')?.({ models: [model('b-model')] });
    await b;
    expect(getModelCatalog().models.map((m) => m.id)).toEqual(['b-model']);

    vi.spyOn(api, 'models').mockRejectedValueOnce(new Error('late'));
    const c = loadModels('c', true);
    setModelCatalog({ status: 'idle' });
    resetModelCatalog();
    await c;
    expect(getModelCatalog().status).toBe('idle');
  });

  it('refreshes only the host on screen after a provider connects', async () => {
    let list = [model('claude')];
    vi.spyOn(api, 'models').mockImplementation(async () => ({ models: list }));
    await refreshModelsForHost('a');
    expect(api.models).not.toHaveBeenCalled();
    await loadModels('a');
    list = [...list, model('openai')];
    await refreshModelsForHost('b');
    expect(getModelCatalog().models).toHaveLength(1);
    await refreshModelsForHost('a');
    expect(getModelCatalog().models).toHaveLength(2);
  });

  it('waits for a load in flight before refreshing', async () => {
    const pending = pendingModels();
    const first = loadModels('a');
    const refresh = refreshModelsForHost('a');
    pending.get('a')?.({ models: [model('one')] });
    await first;
    await vi.waitFor(() => expect(api.models).toHaveBeenCalledTimes(2));
    pending.get('a')?.({ models: [model('one'), model('two')] });
    await refresh;
    expect(getModelCatalog().models).toHaveLength(2);
  });
});

describe('useHostModels', () => {
  function mount(hostId: string | null) {
    let value!: ReturnType<typeof useHostModels>;
    const Probe = (): null => {
      value = useHostModels(hostId);
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe));
    });
    return { current: () => value, unmount: () => act(() => root.unmount()) };
  }
  const setAccounts = (connected: boolean) =>
    act(() => {
      usePresenceStore.setState({
        hosts: {
          h: {
            accounts: {
              claude: {
                backendId: 'claude',
                connected,
                accounts: [{ id: 'x', kind: 'oauth', connected }],
              },
            },
          },
        },
      } as never);
    });

  it('stays idle with no host and reloads a failed read on request', async () => {
    const asked = vi.spyOn(api, 'models').mockResolvedValue({ models: [model('m')] });
    const none = mount(null);
    expect(none.current()).toMatchObject({ status: 'idle', models: [] });
    none.current().reload();
    expect(asked).not.toHaveBeenCalled();
    expect(mount('').current().status).toBe('idle');
    none.unmount();

    const view = mount('h');
    expect(view.current().status).toBe('loading');
    await act(async () => {
      await loadModels('h');
    });
    expect(view.current().models).toEqual([model('m')]);
    await act(async () => view.current().reload());
    expect(asked).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('shows loading for a host whose list is not the cached one, and reloads when its accounts change', async () => {
    const asked = vi.spyOn(api, 'models').mockResolvedValue({ models: [model('m')] });
    setAccounts(true);
    const view = mount('h');
    await act(async () => {
      await Promise.resolve();
    });
    expect(asked).toHaveBeenCalledTimes(1);
    setAccounts(false);
    await act(async () => {
      await Promise.resolve();
    });
    expect(asked).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(mount('other').current().status).toBe('loading');
  });
});
