// The account-wide model pickers: the host's list, the saved value always kept, and why a list is short.

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  configureClient,
  resetModelCatalog,
  setHostModels,
  useJobDefaultLabel,
  useModelOptions,
  usePreferencesStore,
  usePresenceStore,
} from '../../src/index.js';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { platformBase } from '../memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model = (id: string) => ({ id, label: id.toUpperCase() });
const host = (hostId: string) => ({ hostId, online: true, accounts: {} });

function mount(value: string) {
  let got!: ReturnType<typeof useModelOptions>;
  const Probe = (): null => {
    got = useModelOptions(value);
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe));
  });
  return { current: () => got, unmount: () => act(() => root.unmount()) };
}

const connected = (on: boolean) =>
  usePreferencesStore.setState({
    shared: {
      version: 1,
      secrets: { claude: [{ connected: on }], codex: [] },
      hosts: [],
    },
  } as never);

beforeEach(() => {
  configureClient(platformBase);
  resetModelCatalog();
  usePreferencesStore.getState().forget();
  usePresenceStore.setState({ hosts: {} } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('useModelOptions', () => {
  it('says there is no provider before any sign-in, and keeps the saved value', () => {
    connected(false);
    const view = mount('claude-x');
    expect(view.current()).toEqual({
      loading: false,
      options: [{ id: 'claude-x', label: 'claude-x' }],
      problem: { kind: 'no-provider', text: 'Models appear once you connect a provider.' },
    });
    view.unmount();
  });

  it('says the list is not available with no host', () => {
    connected(true);
    const view = mount('');
    expect(view.current()).toEqual({
      loading: false,
      options: [],
      problem: { kind: 'no-host', text: 'The model list isn’t available yet.' },
    });
    view.unmount();
  });

  it('loads the host list, shows loading meanwhile, and does not repeat a listed value', async () => {
    connected(true);
    usePresenceStore.setState({ hosts: { h: host('h') } } as never);
    vi.spyOn(api, 'models').mockResolvedValue({ models: [model('m')] });
    const view = mount('m');
    expect(view.current().loading).toBe(true);
    await act(async () => {
      await vi.waitFor(() => expect(view.current().loading).toBe(false));
    });
    expect(view.current()).toEqual({ loading: false, options: [model('m')], problem: null });
    view.unmount();
  });

  it('says why a failed load left the list short, with the host’s code as the detail', async () => {
    connected(true);
    usePresenceStore.setState({ hosts: { h: host('h') } } as never);
    vi.spyOn(api, 'models').mockRejectedValue(new Error('boom'));
    const view = mount('');
    await act(async () => {
      await vi.waitFor(() => expect(view.current().problem?.kind).toBe('error'));
    });
    const problem = view.current().problem;
    expect(problem?.kind).toBe('error');
    expect(problem && 'detail' in problem && typeof problem.detail).toBe('string');
    expect(problem?.text).not.toBe('');
    view.unmount();
  });

  it('words a failure that came with no code', () => {
    connected(true);
    usePresenceStore.setState({ hosts: { h: host('h') } } as never);
    vi.spyOn(api, 'models').mockReturnValue(new Promise(() => undefined));
    const view = mount('');
    act(() => setHostModels('h', { status: 'error' }));
    expect(view.current().problem?.kind).toBe('error');
    view.unmount();
  });
});

describe('useJobDefaultLabel', () => {
  function label(hostId: string | null): string {
    let got = '';
    const Probe = (): null => {
      got = useJobDefaultLabel(hostId);
      return null;
    };
    act(() => {
      create(createElement(Probe));
    });
    return got;
  }

  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, jobDefaultModel: 'claude-sonnet-5-5' },
    });
  });

  it('names the account’s job default by the catalogue’s short name', () => {
    setHostModels('h1', {
      status: 'ready',
      models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }],
    });
    expect(label('h1')).toBe('Job default · Sonnet 5.5');
  });

  it('still names it by its id when there is no host or no list', () => {
    expect(label(null)).toBe('Job default · Sonnet 5.5');
    setHostModels('h1', { status: 'error', models: [], error: 'daemon_timeout' });
    expect(label('h1')).toBe('Job default · Sonnet 5.5');
  });
});
