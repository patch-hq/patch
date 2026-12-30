// The job editor's Folder field: the host (only with several), then a field
// that opens the same folder picker a new chat uses.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useChatStore, usePresenceStore } from '@patch/client';
import { HostFolderPicker } from '../components/HostFolderPicker.js';

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function serve(hosts: Array<{ hostId: string; roots: string[]; recent: string[] }>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/folders/browse'))
        return json({ dir: null, parent: null, entries: [] });
      if (url.startsWith('/api/folders')) return json({ hosts });
      return json({});
    }),
  );
}

function renderField(props: { hostId: string; folder: string }): ReturnType<typeof vi.fn> {
  const onChange = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <HostFolderPicker {...props} onChange={onChange} testid="job-spawn-folder" />
    </QueryClientProvider>,
  );
  return onChange;
}

beforeEach(() => {
  useChatStore.getState()._reset();
  usePresenceStore.getState().setHostOnline('d1', true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  usePresenceStore.setState({
    hosts: Object.fromEntries(
      ['d1', 'd2'].map((id) => [
        id,
        {
          hostId: id,
          online: true,
          lastSeenAt: null,
          host: null,
          registeredName: `host-${id}`,
          accounts: {},
          folders: null,
        },
      ]),
    ),
  });
});

describe('job editor Folder field', () => {
  it('reads the chosen folder and opens the shared picker over that host’s projects', async () => {
    serve([
      { hostId: 'd1', roots: ['/home/tom/projects/alpha'], recent: ['/home/tom/projects/beta'] },
    ]);
    const onChange = renderField({ hostId: 'd1', folder: '/home/tom/projects/alpha' });
    const field = screen.getByTestId('job-spawn-folder');
    expect(field).toHaveTextContent('alpha');
    expect(field).toHaveTextContent('~/projects/alpha');
    // One host: nothing to choose, so no host control.
    expect(screen.queryByTestId('job-spawn-folder-host')).toBeNull();

    fireEvent.click(field);
    const beta = await screen.findByTestId('folder-option-/home/tom/projects/beta');
    expect(screen.getByTestId('folder-option-/home/tom/projects/alpha')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(beta);
    expect(onChange).toHaveBeenCalledWith('d1', '/home/tom/projects/beta');
    expect(screen.queryByTestId('folder-popup')).toBeNull();
  });

  it('a typed path is taken as the folder on the same host', async () => {
    serve([{ hostId: 'd1', roots: [], recent: [] }]);
    const onChange = renderField({ hostId: 'd1', folder: '' });
    expect(screen.getByTestId('job-spawn-folder')).toHaveTextContent('Choose a folder…');
    fireEvent.click(screen.getByTestId('job-spawn-folder'));
    const input = await screen.findByTestId('folder-picker-search');
    fireEvent.change(input, { target: { value: '/srv/elsewhere' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('d1', '/srv/elsewhere');
  });

  it('with several hosts, changing host clears the folder and opens the picker on the new one', async () => {
    usePresenceStore.getState().setHostOnline('d2', true);
    serve([
      { hostId: 'd1', roots: ['/home/tom/alpha'], recent: [] },
      { hostId: 'd2', roots: ['/home/tom/beta'], recent: [] },
    ]);
    const onChange = renderField({ hostId: 'd1', folder: '/home/tom/alpha' });
    const host = await screen.findByTestId('job-spawn-folder-host');
    fireEvent.change(host, { target: { value: 'd2' } });
    expect(onChange).toHaveBeenCalledWith('d2', '');
    expect(screen.getByTestId('folder-popup')).toBeInTheDocument();
  });
});
