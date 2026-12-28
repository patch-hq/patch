// The screens an adversarial review found still wording their own failure: each says the same four things
// (loading, waiting for the link, failed with Retry, shown), and a refusal never sits beside an empty state.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  api as shared,
  clearDeviceCopies,
  refreshJobTicks,
  useChatStore,
  usePresenceStore,
} from '@patch/client';
import { api } from '../api/rest.js';
import { JobBar } from '../components/JobBar.js';
import { JobTickBar } from '../components/JobTickBar.js';
import { PadPane } from '../components/PadPane.js';
import { RunsTab } from '../routes/jobs/runs/RunsTab.js';
import { AccessTab } from '../routes/webhooks/AccessTab.js';
import { ModelsNote } from '../routes/settings/HooksGroups.js';
import { IdentityStatusRow } from '../routes/settings/IdentityRows.js';

const WAITING = "Opens when you're back online";

function wrap(ui: Parameters<typeof render>[0]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui as never}</MemoryRouter>
    </QueryClientProvider>,
  );
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
  clearDeviceCopies();
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('JobBar', () => {
  it('says why the job could not be read and offers Retry, which asks again', async () => {
    const get = vi.spyOn(api, 'getJob').mockRejectedValueOnce(new Error('refused'));
    wrap(<JobBar chatId="c1" jobId="j1" at={1} />);
    await waitFor(() => expect(screen.getByTestId('job-bar')).toHaveTextContent('refused'));
    get.mockResolvedValue({ id: 'j1', name: 'digest' } as never);
    fireEvent.click(screen.getByTestId('job-bar-retry'));
    await waitFor(() => expect(screen.getByTestId('job-bar')).toHaveTextContent('digest'));
    expect(screen.queryByTestId('job-bar-retry')).toBeNull();
  });
});

describe('JobTickBar', () => {
  const tick = { jobId: 'j1', name: 'Resume', trigger: 'cron', schedule: '*/5 * * * *' } as never;

  it('keeps the times it holds when a refresh fails', async () => {
    const ticks = vi.spyOn(shared, 'chatJobTicks').mockResolvedValue({
      jobs: [{ ...(tick as object), nextFireAt: Date.now() + 60_000, periodMs: 1 }],
    } as never);
    render(<JobTickBar chatId="held" />);
    await settle();
    expect(screen.getByTestId('job-tick-bar')).toBeTruthy();
    ticks.mockRejectedValue(new Error('refused'));
    act(() => refreshJobTicks('held'));
    await settle();
    expect(screen.getByTestId('job-tick-bar')).toBeTruthy();
    expect(screen.queryByTestId('job-tick-bar-error')).toBeNull();
  });

  it('with nothing held, says why and Retry asks again', async () => {
    const ticks = vi.spyOn(shared, 'chatJobTicks').mockRejectedValue(new Error('refused'));
    render(<JobTickBar chatId="none" />);
    await settle();
    expect(screen.getByTestId('job-tick-bar-error')).toHaveTextContent('refused');
    ticks.mockResolvedValue({
      jobs: [{ ...(tick as object), nextFireAt: null, periodMs: null }],
    } as never);
    fireEvent.click(screen.getByTestId('job-tick-bar-retry'));
    await settle();
    expect(screen.getByTestId('job-tick-bar')).toBeTruthy();
  });
});

describe('PadPane before the Pad is here', () => {
  it('is loading, not a blank pane, then waiting with the link down, then failed with Retry', async () => {
    const get = vi.spyOn(shared, 'getPad').mockReturnValue(new Promise(() => {}));
    wrap(<PadPane padId="p1" />);
    expect(screen.getByTestId('load-loading')).toBeTruthy();
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(screen.getByText(WAITING)).toBeTruthy();
    cleanup();
    clearDeviceCopies();
    usePresenceStore.getState().setConnection('connected');
    get.mockRejectedValue(new Error('refused'));
    wrap(<PadPane padId="p2" />);
    await settle();
    expect(screen.getByTestId('load-failed')).toHaveTextContent('Failed to load this pad: refused');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('RunsTab before the jobs are here', () => {
  it('is waiting with the link down, and failed with Retry, never the raw message alone', async () => {
    vi.spyOn(shared, 'listJobs').mockRejectedValue(new Error('refused'));
    wrap(<RunsTab jobId="j1" />);
    await settle();
    expect(screen.getByTestId('load-failed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(screen.getByText(WAITING)).toBeTruthy();
  });
});

describe('AccessTab before the setting is here', () => {
  it('does not claim a mode while loading or refused, and Retry asks again', async () => {
    const get = vi.spyOn(api, 'getWebhookAccess').mockRejectedValueOnce(new Error('refused'));
    wrap(<AccessTab />);
    await settle();
    expect(screen.queryByTestId('wh-access-mode')).toBeNull();
    expect(screen.getByTestId('wh-access-error')).toHaveTextContent('refused');
    get.mockResolvedValue({ mode: 'any', chatIds: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('wh-access-mode')).toBeTruthy();
  });

  it('is loading, with no mode shown, while the read is out', () => {
    vi.spyOn(api, 'getWebhookAccess').mockReturnValue(new Promise(() => {}));
    wrap(<AccessTab />);
    expect(screen.getByTestId('load-loading')).toBeTruthy();
    expect(screen.queryByTestId('wh-access-mode')).toBeNull();
  });
});

describe('the hook editor Model row', () => {
  const catalog = (status: 'idle' | 'loading' | 'ready' | 'error', error?: string) =>
    ({ models: [], status, ...(error ? { error } : {}), reload: vi.fn() }) as never;

  it('says it is loading, is waiting with the link down, and offers Retry when refused', () => {
    const { rerender } = render(<ModelsNote catalog={catalog('loading')} />);
    expect(screen.getByTestId('hook-editor-model-error')).toHaveTextContent('Loading…');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(screen.getByTestId('hook-editor-model-error')).toHaveTextContent(WAITING);
    act(() => usePresenceStore.getState().setConnection('connected'));
    const reload = vi.fn();
    rerender(
      <ModelsNote catalog={{ ...(catalog('error', 'refused') as object), reload } as never} />,
    );
    expect(screen.getByTestId('hook-editor-model-error')).toHaveTextContent('refused');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalled();
    rerender(<ModelsNote catalog={catalog('ready')} />);
    expect(screen.queryByTestId('hook-editor-model-error')).toBeNull();
  });
});

describe('the identity status row', () => {
  it('is loading, waiting with the link down, and failed with a Retry that asks again', async () => {
    const get = vi.spyOn(api, 'webBotAuthStatus').mockReturnValue(new Promise(() => {}));
    wrap(<IdentityStatusRow />);
    expect(screen.getByText('Checking…')).toBeTruthy();
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(screen.getByText(WAITING)).toBeTruthy();
    cleanup();
    usePresenceStore.getState().setConnection('connected');
    get.mockRejectedValueOnce(new Error('refused'));
    wrap(<IdentityStatusRow />);
    await waitFor(() => expect(screen.getByText('refused')).toBeTruthy());
    get.mockResolvedValue({ ready: false, issue: 'no key' } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('no key')).toBeTruthy());
  });
});

describe('a scheduled-jobs bar for a chat the server said has none', () => {
  it('does not grow an error bar when a later refresh fails', async () => {
    const ticks = vi.spyOn(shared, 'chatJobTicks').mockResolvedValue({ jobs: [] } as never);
    render(<JobTickBar chatId="known-empty" />);
    await settle();
    ticks.mockRejectedValue(new Error('refused'));
    act(() => refreshJobTicks('known-empty'));
    await settle();
    expect(screen.queryByTestId('job-tick-bar-error')).toBeNull();
    expect(screen.queryByTestId('job-tick-bar')).toBeNull();
  });
});
