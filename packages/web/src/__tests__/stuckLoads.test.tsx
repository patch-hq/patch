// A load that never answers: after 8 seconds the screen says "Still loading", and Retry sends a new request
// rather than joining the one that is stuck (spec/12 § Loading).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  api as shared,
  clearDeviceCopies,
  useChatStore,
  usePreferencesStore,
  usePresenceStore,
} from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { api } from '../api/rest.js';
import { FolderPicker } from '../components/FolderPicker.js';
import { PairingCode } from '../components/PairingCode.js';
import { createQueryClient } from '../lib/queryClient.js';
import { useJobs } from '../lib/jobs.js';
import { useQueryView } from '../lib/useQueryView.js';
import { LoadState } from '../components/LoadState.js';
import { ComputerUseGroups } from '../routes/settings/ComputerUseGroups.js';
import { SettingsGate } from '../components/SettingsGate.js';
import { ChatSearchResults } from '../components/search/ChatSearchResults.js';
import { ArtifactsPage } from '../components/ArtifactsPage.js';
import { ManagerSessionRow } from '../routes/settings/ManagerRows.js';
import { ServerInfoRows } from '../routes/settings/ServerRows.js';
import { MoveChoose } from '../routes/settings/move/MoveChoose.js';

const wrap = (ui: ReactElement) =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function JobCount() {
  const read = useJobs();
  const { view, retry } = useQueryView(read, read.retry);
  if (read.data) return <p>{read.data.jobs.length} jobs</p>;
  return <LoadState view={view} failed={{ text: 'failed' }} onRetry={retry} />;
}

beforeEach(() => {
  vi.useFakeTimers();
  clearDeviceCopies();
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const browser = (
  <FolderPicker hostId="h1" projects={[]} selected="" onChoose={() => {}} onClose={() => {}} />
);
const roots = { hostId: 'h1', dir: null, parent: null, entries: [{ name: 'code', path: '/code' }] };

const CASES: {
  name: string;
  ui: ReactElement;
  spy: () => ReturnType<typeof vi.spyOn>;
  answer: unknown;
  shown: string | RegExp;
  open?: () => void;
}[] = [
  {
    name: 'the folder browser',
    ui: browser,
    spy: () => vi.spyOn(api, 'browseFolders') as never,
    answer: roots,
    shown: 'code',
    open: () => fireEvent.click(screen.getByTestId('folder-browse')),
  },
  {
    name: 'Computer use',
    ui: <ComputerUseGroups />,
    spy: () => vi.spyOn(api, 'computerUse') as never,
    answer: { hosts: [] },
    shown: 'No hosts are online.',
  },
  {
    name: 'the server’s own rows',
    ui: <ServerInfoRows />,
    spy: () => vi.spyOn(api, 'server') as never,
    answer: { machine: 'Mac mini', version: '1.2.3', dataDir: '/data' },
    shown: 'Mac mini',
  },
  {
    name: 'Move server',
    ui: <MoveChoose onClose={() => {}} />,
    spy: () => vi.spyOn(api, 'serverMovePreflight') as never,
    answer: { eligible: false, reason: 'Not from here' },
    shown: 'Not from here',
  },
  {
    name: 'a pairing code',
    ui: <PairingCode />,
    spy: () => vi.spyOn(api, 'hostPairStart') as never,
    answer: { nonce: 'abc' },
    shown: 'abc',
  },
  {
    name: 'the account’s settings',
    ui: <SettingsGate>the app</SettingsGate>,
    spy: () => {
      usePreferencesStore.getState().forget();
      return vi.spyOn(shared, 'settings') as never;
    },
    answer: { preferences: DEFAULT_SHARED_SETTINGS, devices: [], push: { tokenCount: 0 } },
    shown: 'the app',
  },
  {
    name: 'chat search',
    ui: <ChatSearchResults query="quokka" />,
    spy: () => vi.spyOn(api, 'searchChats') as never,
    answer: { hits: [], counts: {}, indexing: null },
    shown: /No chats match/,
  },
  {
    name: 'Artifacts',
    ui: <ArtifactsPage show={undefined} tabId="t" />,
    spy: () => vi.spyOn(shared, 'listArtifacts') as never,
    answer: { artifacts: [], total: 0 },
    shown: 'No artifacts yet',
  },
  {
    name: 'the Manager’s session',
    ui: <ManagerSessionRow />,
    spy: () => vi.spyOn(api, 'getChat') as never,
    answer: { session: null },
    shown: 'No session yet',
  },
  {
    name: 'the jobs list',
    ui: <JobCount />,
    spy: () => vi.spyOn(shared, 'listJobs') as never,
    answer: { jobs: [] },
    shown: '0 jobs',
  },
];

describe('a request that never answers', () => {
  it.each(CASES)('$name: Still loading, and Retry asks again', async (c) => {
    const ask = c.spy() as unknown as {
      mockReturnValue(v: unknown): void;
      mockResolvedValue(v: unknown): void;
      mock: { calls: unknown[] };
    };
    ask.mockReturnValue(new Promise(() => {}));
    wrap(c.ui);
    c.open?.();
    await pass(7000);
    expect(screen.queryByText('Still loading', { exact: false })).toBeNull();
    await pass(2500);
    expect(screen.getByText('Still loading', { exact: false })).toBeTruthy();
    const before = ask.mock.calls.length;

    // Still stuck: a new request went out, and its own 8 seconds began.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await pass(300);
    expect(ask.mock.calls.length).toBe(before + 1);
    expect(screen.queryByText('Still loading', { exact: false })).toBeNull();

    await pass(9000);
    ask.mockResolvedValue(c.answer);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await pass(300);
    expect(screen.getByText(c.shown)).toBeTruthy();
  });

  it('a list that polls keeps waiting for an answer slower than its poll', async () => {
    const ask = vi.spyOn(shared, 'listArtifacts');
    ask.mockImplementation(
      () => new Promise((yes) => setTimeout(() => yes({ artifacts: [], total: 0 }), 25_000)),
    );
    wrap(<ArtifactsPage show={undefined} tabId="t" />);
    await pass(24_000);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Still loading', { exact: false })).toBeTruthy();
    await pass(2000);
    expect(screen.queryByText('Still loading', { exact: false })).toBeNull();
  });

  it('with the link down each waits for the connection, with no Retry', async () => {
    usePresenceStore.getState().setConnection('reconnecting');
    vi.spyOn(api, 'server').mockReturnValue(new Promise(() => {}));
    wrap(<ServerInfoRows />);
    await pass(10_000);
    expect(screen.getByText("Opens when you're back online")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});
