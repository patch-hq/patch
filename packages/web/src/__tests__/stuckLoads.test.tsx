// A load that never answers: after 8 seconds the screen says "Still loading", and Retry sends a new request
// rather than joining the one that is stuck (spec/12 § Loading).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { api as shared, clearDeviceCopies, useChatStore, usePresenceStore } from '@patch/client';
import { api } from '../api/rest.js';
import { FolderPicker } from '../components/FolderPicker.js';
import { PairingCode } from '../components/PairingCode.js';
import { createQueryClient } from '../lib/queryClient.js';
import { useJobs } from '../lib/jobs.js';
import { useQueryView } from '../lib/useQueryView.js';
import { LoadState } from '../components/LoadState.js';
import { ComputerUseGroups } from '../routes/settings/ComputerUseGroups.js';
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
    await pass(10);
    expect(ask.mock.calls.length).toBe(before + 1);
    expect(screen.queryByText('Still loading', { exact: false })).toBeNull();

    await pass(9000);
    ask.mockResolvedValue(c.answer);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await pass(10);
    expect(screen.getByText(c.shown)).toBeTruthy();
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
