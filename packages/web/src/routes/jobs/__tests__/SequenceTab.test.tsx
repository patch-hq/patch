import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api as sharedApi } from '@patch/client';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { SequenceTab } from '../sequence/SequenceTab.js';
import { follows, makeJob } from '@patch/client/testing';

const jobs = () => [
  makeJob({ id: 'h', name: 'Deploy' }),
  follows('a', 'h', { name: 'Smoke', createdAt: 2 }),
  follows('b', 'a', { name: 'Notes', createdAt: 3 }),
];

function open(list = jobs()) {
  vi.spyOn(sharedApi, 'listJobs').mockResolvedValue({ jobs: list });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <SequenceTab head="h" tabId="t1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ confirm: vi.fn().mockResolvedValue(true) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SequenceTab', () => {
  it('shows the head and numbered steps; Save waits for a change', async () => {
    open();
    expect(await screen.findByText('Deploy sequence')).toBeInTheDocument();
    expect(screen.getByTestId('step-a')).toHaveTextContent('2');
    expect(screen.getByTestId('step-b')).toHaveTextContent('3');
    expect(screen.getByTestId('sequence-save')).toBeDisabled();
    expect(screen.getByTestId('step-up-a')).toBeDisabled();
  });

  it('marks its tab dirty while it holds unsaved changes', async () => {
    const setDirty = vi.spyOn(useLayoutStore.getState(), 'setDirty');
    open();
    fireEvent.change(await screen.findByTestId('step-cond-b'), { target: { value: 'any' } });
    await waitFor(() => expect(setDirty).toHaveBeenLastCalledWith('t1', true));
  });

  it('a condition change writes just that job', async () => {
    const patch = vi.spyOn(sharedApi, 'patchJob').mockResolvedValue({});
    open();
    fireEvent.change(await screen.findByTestId('step-cond-b'), { target: { value: 'any' } });
    fireEvent.click(screen.getByTestId('sequence-save'));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith('b', {
      trigger: { type: 'follows', jobId: 'a', on: 'any' },
    });
  });

  it('a reorder re-points each step, head outwards', async () => {
    const patch = vi.spyOn(sharedApi, 'patchJob').mockResolvedValue({});
    open();
    fireEvent.click(await screen.findByTestId('step-down-a'));
    fireEvent.click(screen.getByTestId('sequence-save'));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls.map((c) => c[0])).toEqual(['b', 'a']);
  });

  it('removing a step deletes its job after naming it, and re-points the next', async () => {
    const patch = vi.spyOn(sharedApi, 'patchJob').mockResolvedValue({});
    const del = vi.spyOn(sharedApi, 'deleteJob').mockResolvedValue({});
    open();
    fireEvent.click(await screen.findByTestId('step-remove-a'));
    fireEvent.click(screen.getByTestId('sequence-save'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('a'));
    const confirm = useUiStore.getState().confirm as ReturnType<typeof vi.fn>;
    expect(confirm.mock.calls[0]?.[0].message).toContain('Smoke');
    expect(patch).toHaveBeenCalledWith('b', {
      trigger: { type: 'follows', jobId: 'h', on: 'success' },
    });
  });

  it('stops at the first failure, reports it and reloads from the server', async () => {
    const patch = vi
      .spyOn(sharedApi, 'patchJob')
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('refused'));
    const push = vi.spyOn(useUiStore.getState(), 'pushError');
    open();
    fireEvent.click(await screen.findByTestId('step-down-a'));
    fireEvent.click(screen.getByTestId('sequence-save'));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(patch).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(sharedApi.listJobs).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('sequence-save')).toBeDisabled());
  });
});
