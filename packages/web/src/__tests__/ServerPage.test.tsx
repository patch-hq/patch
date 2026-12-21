// Settings → Server (spec/14 § Server): the machine, version and size of the server's chat records.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { SettingsPageView } from '../routes/settings/SettingsPageView.js';
import { SettingsNavProvider } from '../routes/settings/ui.js';

const INFO = {
  version: '0.9.412',
  machine: 'Mac mini',
  dataDir: '/Users/tom/Library/Application Support/Patch/server/data',
  dataBytes: 1.2 * 1024 ** 3,
};

function serve(status: number, body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

function renderPage(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SettingsNavProvider value={() => {}}>
          <SettingsPageView pageId="server" />
        </SettingsNavProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ServerPage', () => {
  it('shows the machine, version, size and folder, with Move', async () => {
    serve(200, INFO);
    renderPage();
    await waitFor(() => expect(screen.getByTestId('server-machine')).toHaveTextContent('Mac mini'));
    expect(screen.getByTestId('server-version')).toHaveTextContent('0.9.412');
    expect(screen.getByTestId('server-data')).toHaveTextContent('1.2 GB');
    expect(screen.getByTestId('server-data')).toHaveTextContent(INFO.dataDir);
    expect(screen.getByRole('button', { name: 'Move' })).toBeEnabled();
  });

  it('shows a dash when the size could not be measured', async () => {
    serve(200, { ...INFO, dataBytes: undefined });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('server-machine')).toHaveTextContent('Mac mini'));
    expect(screen.getByTestId('server-data')).toHaveTextContent('—');
  });

  it('says so when the server is too old to answer', async () => {
    serve(404, { error: 'not found' });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This server is too old to show this.',
    );
    expect(screen.queryByTestId('server-machine')).toBeNull();
  });

  it('reports any other failure', async () => {
    serve(500, { error: 'boom' });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });
});
