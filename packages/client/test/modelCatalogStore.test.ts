// The model catalogue is live, per host, and never falls back to a list that may be stale.

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  getHostModels,
  resetModelCatalog,
  setHostModels,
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
  const settle = () => act(async () => void (await Promise.resolve()));
  const setAccounts = (hostId: string, connected: boolean) =>
    act(() => {
      usePresenceStore.setState({
        hosts: {
          [hostId]: {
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

  it('starts empty: there is no baked-in list to go stale', () => {
    expect(getHostModels('h')).toEqual({ models: [], status: 'idle' });
  });

  it('loads the host list and keeps a failed backend visible', async () => {
    vi.spyOn(api, 'models').mockResolvedValue({
      models: [model('a')],
      errors: [{ backend: 'claude', code: 'upstream', message: 'HTTP 401' }],
      fetchedAt: '2026-08-03T09:00:00.000Z',
    });
    const view = mount('h1');
    expect(view.current().status).toBe('loading');
    await settle();
    expect(view.current()).toMatchObject({
      status: 'ready',
      models: [model('a')],
      backendErrors: [{ backend: 'claude', code: 'upstream', message: 'HTTP 401' }],
      fetchedAt: '2026-08-03T09:00:00.000Z',
    });
    expect(api.models).toHaveBeenCalledWith('h1');
    view.unmount();
  });

  it('shows a failure instead of a stale list, and retries on request', async () => {
    vi.spyOn(api, 'models').mockRejectedValueOnce(new Error('daemon_timeout'));
    const view = mount('h1');
    await settle();
    expect(view.current()).toMatchObject({ status: 'error', models: [], error: 'daemon_timeout' });
    vi.spyOn(api, 'models').mockRejectedValueOnce('boom');
    await act(async () => view.current().reload());
    expect(view.current().error).toBe('boom');
    vi.spyOn(api, 'models').mockResolvedValueOnce({ models: [model('m')] });
    await act(async () => view.current().reload());
    expect(view.current()).toMatchObject({ status: 'ready', models: [model('m')] });
    view.unmount();
  });

  it('treats a response without a models list as a failure', async () => {
    vi.spyOn(api, 'models').mockResolvedValueOnce({} as never);
    const view = mount('h1');
    await settle();
    expect(view.current()).toMatchObject({ status: 'error', models: [] });
    view.unmount();
  });

  it('stays idle with no host', () => {
    const asked = vi.spyOn(api, 'models');
    const view = mount(null);
    expect(view.current()).toMatchObject({ status: 'idle', models: [] });
    view.current().reload();
    expect(asked).not.toHaveBeenCalled();
    view.unmount();
  });

  it('keeps one catalogue per host and asks once however many subscribe', async () => {
    const pending = pendingModels();
    const a1 = mount('a');
    const a2 = mount('a');
    const b = mount('b');
    expect(api.models).toHaveBeenCalledTimes(2);
    pending.get('b')?.({ models: [model('b-model')] });
    pending.get('a')?.({ models: [model('a-model')] });
    await settle();
    expect(a1.current().models).toEqual([model('a-model')]);
    expect(a2.current().models).toEqual([model('a-model')]);
    expect(b.current().models).toEqual([model('b-model')]);
    expect(getHostModels('a').models).toEqual([model('a-model')]);
    for (const v of [a1, a2, b]) v.unmount();
    const again = mount('a');
    expect(again.current().status).toBe('ready');
    again.unmount();
  });

  it('lets a newer request win over a slower, superseded one', async () => {
    const asked: Array<(a: Answer) => void> = [];
    vi.spyOn(api, 'models').mockImplementation(
      () => new Promise<Answer>((resolve) => asked.push(resolve)),
    );
    const view = mount('a');
    act(() => view.current().reload());
    asked[1]?.({ models: [model('new')] });
    await settle();
    asked[0]?.({ models: [model('old')] });
    await settle();
    expect(view.current().models).toEqual([model('new')]);
    view.unmount();
  });

  it('does not let a superseded request that fails overwrite the newer list', async () => {
    const asked: Array<{ resolve: (a: Answer) => void; reject: (e: Error) => void }> = [];
    vi.spyOn(api, 'models').mockImplementation(
      () => new Promise<Answer>((resolve, reject) => asked.push({ resolve, reject })),
    );
    const view = mount('a');
    act(() => view.current().reload());
    asked[1]?.resolve({ models: [model('new')] });
    await settle();
    asked[0]?.reject(new Error('timeout'));
    await settle();
    expect(view.current()).toMatchObject({ status: 'ready', models: [model('new')] });
    view.unmount();
  });

  it('ignores an answer that arrives after a reset', async () => {
    const pending = pendingModels();
    mount('a').unmount();
    resetModelCatalog();
    pending.get('a')?.({ models: [model('late')] });
    await settle();
    expect(getHostModels('a').status).toBe('idle');
  });

  it('reloads only the host whose accounts changed', async () => {
    const asked = vi.spyOn(api, 'models').mockResolvedValue({ models: [model('m')] });
    setAccounts('a', true);
    const a = mount('a');
    const b = mount('b');
    await settle();
    expect(asked).toHaveBeenCalledTimes(2);
    setAccounts('a', false);
    await settle();
    expect(asked.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'a']);
    a.unmount();
    b.unmount();
  });

  it('does not ask for a seeded host', () => {
    const asked = vi.spyOn(api, 'models');
    setHostModels('h', { status: 'ready', models: [model('m')] });
    const view = mount('h');
    expect(view.current().models).toEqual([model('m')]);
    expect(asked).not.toHaveBeenCalled();
    view.unmount();
  });
});
