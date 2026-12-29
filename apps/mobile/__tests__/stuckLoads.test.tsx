// A load that never answers: after 8 seconds the page says "Still loading", and Retry sends a new request. A page
// that polls holds one request however long it is left open with no connection (spec/12 § Loading).

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import { usePreferencesStore, usePresenceStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS, SEARCH_DEFAULT_SORT } from '@patch/wire';
import { actAsync, byTestId, findHost, queryHost, renderRN, textOf } from './testUtils/render';
import { mockClientApi } from './testUtils/mockClientApi';
import { api } from '../src/api/rest';
import { SettingsGate } from '../src/components/SettingsGate';
import { SearchResults } from '../src/components/chats/SearchResults';
import { Text } from 'react-native';
import { MemoriesBrowser, MemoryDetail } from '../src/components/settings/MemoriesSection';
import { ComputerUseList } from '../src/components/settings/ComputerUseSection';
import { IssueReporting } from '../src/components/settings/IssueReporting';
import { IdentityStatus } from '../src/components/settings/AgentIdentitySection';
import { DeviceLink } from '../src/components/settings/devices/DevicesList';
import { FolderPickerSheet } from '../src/components/FolderPickerSheet';

mockClientApi({
  memory: vi.fn(),
  memories: vi.fn(),
  settings: vi.fn(),
  searchChats: vi.fn(),
  computerUse: vi.fn(),
  issueReporting: vi.fn(),
  webBotAuthStatus: vi.fn(),
  surfacePairStart: vi.fn(),
  browseFolders: vi.fn(),
});

const never = (): Promise<never> => new Promise(() => {});
const mounted: ReactTestRenderer[] = [];
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await actAsync(() => {
    r = renderRN(el);
  });
  mounted.push(r);
  return r;
}
const pass = (ms: number): Promise<void> =>
  actAsync(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const text = (r: ReactTestRenderer): string => textOf(r.root);
const retryOf = (r: ReactTestRenderer) =>
  r.root
    .findAll((i) => typeof i.props.onPress === 'function')
    .filter((i) => textOf(i) === 'Retry')[0];

beforeEach(() => {
  vi.useFakeTimers();
  usePreferencesStore.getState().forget();
  usePresenceStore.getState().setConnection('connected');
});
afterEach(async () => {
  await actAsync(() => mounted.splice(0).forEach((r) => r.unmount()));
  vi.useRealTimers();
  vi.clearAllMocks();
});

const sheet = (
  <FolderPickerSheet
    visible
    recents={[]}
    hosts={[{ hostId: 'h1', name: 'box', online: true }]}
    currentHostId="h1"
    onPick={() => {}}
    onDismiss={() => {}}
  />
);
const press = (r: ReactTestRenderer, id: string): Promise<void> =>
  actAsync(() => findHost(r.root, byTestId(id)).props.onPress());

const CASES: {
  name: string;
  el: React.ReactElement;
  ask:
    | 'memory'
    | 'memories'
    | 'settings'
    | 'computerUse'
    | 'issueReporting'
    | 'webBotAuthStatus'
    | 'surfacePairStart'
    | 'browseFolders';
  answer: unknown;
  shown: string;
  open?: string;
  /** What asks, when it is not the screen itself. */
  start?: () => void;
}[] = [
  {
    name: 'a memory',
    el: <MemoryDetail id="m1" />,
    ask: 'memory',
    answer: {
      id: 'm1',
      name: 'nav',
      file: 'nav.md',
      description: 'Nav bar',
      memoryType: 'feedback',
      scope: 'portfolio',
      updatedAt: 1,
      body: 'x',
    },
    shown: 'Delete',
  },
  {
    name: 'the memories list',
    el: <MemoriesBrowser />,
    ask: 'memories',
    answer: { entries: [], total: 0, scopes: [] },
    shown: 'No memories yet',
  },
  {
    name: 'the account’s settings',
    el: (
      <SettingsGate>
        <Text>the app</Text>
      </SettingsGate>
    ),
    ask: 'settings',
    answer: { preferences: DEFAULT_SHARED_SETTINGS, devices: [], push: { tokenCount: 0 } },
    shown: 'the app',
    start: () => void usePreferencesStore.getState().load(),
  },
  {
    name: 'Computer use',
    el: <ComputerUseList />,
    ask: 'computerUse',
    answer: { hosts: [] },
    shown: 'No hosts are online.',
  },
  {
    name: 'issue reporting',
    el: <IssueReporting />,
    ask: 'issueReporting',
    answer: { enabled: false, tokenConfigured: true, pending: 3, issues: [], lastError: null },
    shown: 'Not filed yet',
  },
  {
    name: 'the agent identity',
    el: <IdentityStatus />,
    ask: 'webBotAuthStatus',
    answer: { ready: false, issue: 'No address' },
    shown: 'No address',
  },
  {
    name: 'a pairing code',
    el: <DeviceLink />,
    ask: 'surfacePairStart',
    answer: { nonce: 'abc123' },
    shown: 'abc123',
    open: 'link-device',
  },
  {
    name: 'the folder browser',
    el: sheet,
    ask: 'browseFolders',
    answer: { dir: null, parent: null, entries: [{ name: 'code', path: '/code' }] },
    shown: 'code',
    open: 'folder-sheet-browse',
  },
];

describe('a request that never answers', () => {
  it.each(CASES)('$name: Still loading, and Retry asks again', async (c) => {
    const ask = vi.mocked(api[c.ask] as () => Promise<unknown>);
    ask.mockImplementation(never);
    const r = await render(c.el);
    if (c.start) await actAsync(c.start);
    if (c.open) await press(r, c.open);
    await pass(7000);
    expect(text(r)).not.toContain('Still loading');
    await pass(2500);
    expect(text(r)).toContain('Still loading');
    // However often it polls, one request is out.
    expect(ask).toHaveBeenCalledTimes(1);

    // Still stuck: Retry sends a second request, and is seen to start again.
    await actAsync(() => retryOf(r)!.props.onPress());
    await pass(1);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(text(r)).not.toContain('Still loading');
    await pass(9000);

    ask.mockResolvedValue(c.answer);
    await actAsync(() => retryOf(r)!.props.onPress());
    await pass(1);
    expect(text(r)).toContain(c.shown);
  });

  it.each(CASES)('$name: with no connection, waits with no Retry and one request', async (c) => {
    usePresenceStore.getState().setConnection('reconnecting');
    const ask = vi.mocked(api[c.ask] as () => Promise<unknown>);
    ask.mockImplementation(never);
    const r = await render(c.el);
    if (c.start) await actAsync(c.start);
    if (c.open) await press(r, c.open);
    await pass(60_000);
    expect(text(r)).toContain("Opens when you're back online");
    expect(retryOf(r)).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('chat search: Retry sends a new search and is seen to start again', async () => {
    const ask = vi.mocked(api.searchChats as () => Promise<unknown>);
    ask.mockImplementation(never);
    const r = await render(
      <SearchResults
        query="quokka"
        exclude={[]}
        onToggle={() => {}}
        sort={SEARCH_DEFAULT_SORT}
        onSort={() => {}}
      />,
    );
    await pass(10_000);
    expect(text(r)).toContain('Still loading');
    await actAsync(() => retryOf(r)!.props.onPress());
    await pass(1);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(text(r)).not.toContain('Still loading');
  });

  it('a poll that fails leaves the hosts’ last state named as unchecked, and the next one that works clears it', async () => {
    const ask = vi.mocked(api.computerUse as () => Promise<unknown>);
    ask.mockResolvedValue({ hosts: [] });
    const r = await render(<ComputerUseList />);
    await pass(1);
    ask.mockRejectedValueOnce(new Error('refused'));
    await pass(2000);
    expect(queryHost(r.root, byTestId('computer-use-error'))).not.toBeNull();
    await pass(2000);
    expect(queryHost(r.root, byTestId('computer-use-error'))).toBeNull();
  });
});
