import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { usePreferencesStore } from '@patch/client';
import { api } from '../api/rest.js';
import { OutsideAccessField } from '../routes/webhooks/OutsideAccessField.js';

const read = vi.hoisted(() => ({ jobs: [] as object[] }));
vi.mock('../routes/jobs/list/useJobsQuery.js', () => ({
  useJobsQuery: () => ({ data: { jobs: read.jobs } }),
}));

const job = (over: object) => ({ id: 'j1', action: { type: 'agent' }, ...over });

function show(jobs: object[]): void {
  read.jobs = jobs;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <OutsideAccessField jobId="j1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const account = (outsideContent: 'ask' | 'settings'): void =>
  usePreferencesStore.setState({ preferences: { outsideContent } as never });
beforeEach(() => account('ask'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a job’s agent access', () => {
  it('reads Always ask until the job uses the person’s settings, and links to them', async () => {
    show([job({})]);
    const seg = screen.getByTestId('job-outside-access');
    expect(seg.querySelector('[aria-selected="true"]')).toHaveTextContent('Always ask');
    expect(screen.getByTestId('job-outside-settings')).toHaveAttribute(
      'href',
      '/settings/agent-access',
    );
  });

  it('shows Use my settings, not to be changed here, while the account is on it', () => {
    account('settings');
    show([job({})]);
    const seg = screen.getByTestId('job-outside-access');
    expect(seg.querySelector('[aria-selected="true"]')).toHaveTextContent('Use my settings');
    for (const button of seg.querySelectorAll('button')) expect(button).toBeDisabled();
  });

  it('saves the change at once', async () => {
    show([job({})]);
    const set = vi.spyOn(api, 'setOutsideAccess').mockResolvedValue(undefined as never);
    fireEvent.click(await screen.findByText('Use my settings'));
    await waitFor(() => expect(set).toHaveBeenCalledWith('j1', true));
  });

  it('is not offered on a script', async () => {
    show([job({ action: { type: 'script' } })]);
    await waitFor(() => expect(screen.queryByTestId('job-outside-access')).toBeNull());
  });
});
