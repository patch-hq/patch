// The first minutes of a new user's app, with nothing connected (design/setup-wizard):
// what the model list says and the Connect
// page every "Sign in" goes to.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, renderHook } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useModelOptions } from '../routes/settings/modelOptions.js';
import { ConnectRoute } from '../routes/ConnectRoute.js';
import { resetModelCatalog, setModelCatalog } from '../lib/models.js';
import {
  clearHosts,
  clearSharedAccounts,
  reportHost,
  setSharedAccounts,
} from './presenceHelpers.js';

beforeEach(() => {
  clearHosts();
  clearSharedAccounts();
  resetModelCatalog();
});
afterEach(() => {
  clearSharedAccounts();
  resetModelCatalog();
});

describe('the model list with no AI connected', () => {
  it('says models arrive with a sign-in, not the host’s refusal code', () => {
    setSharedAccounts({});
    reportHost('h1');
    setModelCatalog({ models: [], status: 'error', error: 'upstream' });
    const { result } = renderHook(() => useModelOptions('claude-opus-5'));
    expect(result.current.problem).toEqual({
      kind: 'no-provider',
      text: 'Models appear once you connect a provider.',
    });
    // The default is kept as an option.
    expect(result.current.options.map((o) => o.id)).toEqual(['claude-opus-5']);
  });

  it('with an AI connected, a failure is said in words and the code kept for Details', () => {
    setSharedAccounts({ claude: [{ connected: true }] });
    reportHost('h1');
    const { result } = renderHook(() => useModelOptions('claude-opus-5'));
    act(() => setModelCatalog({ models: [], status: 'error', error: 'upstream' }));
    expect(result.current.problem).toEqual({
      kind: 'error',
      text: 'Couldn’t load models',
      detail: 'upstream',
    });
  });

  it('a failure with no code still reads as English', () => {
    setSharedAccounts({ claude: [{ connected: true }] });
    reportHost('h1');
    const { result } = renderHook(() => useModelOptions('claude-opus-5'));
    act(() => setModelCatalog({ models: [], status: 'error' }));
    expect(result.current.problem).toMatchObject({ kind: 'error', detail: 'unknown error' });
  });
});

describe('the Connect page', () => {
  function renderConnect(): void {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/chats/new', '/connect']} initialIndex={1}>
          <Routes>
            <Route path="/connect" element={<ConnectRoute />} />
            <Route path="/chats/new" element={<div data-testid="back-in-chat" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('leads with signing in to Claude, offers an API key, and Later goes back', () => {
    setSharedAccounts({});
    renderConnect();
    expect(screen.getByRole('heading', { name: 'Connect a provider' })).toBeInTheDocument();
    expect(screen.queryByTestId('welcome-claude-plans')).toBeNull();
    expect(screen.getByTestId('claude-add-api-key')).toBeInTheDocument();
    expect(screen.getByTestId('claude-signin-start')).toBeInTheDocument();
    const close = screen.getByTestId('connect-close');
    expect(close).toHaveTextContent('Later');
    fireEvent.click(close);
    expect(screen.getByTestId('back-in-chat')).toBeInTheDocument();
  });

  it('once connected, the account shows and the way out reads Done', () => {
    setSharedAccounts({ claude: [{ connected: true }] });
    renderConnect();
    expect(screen.getByTestId('welcome-claude-connected')).toHaveTextContent('Claude 0');
    expect(screen.queryByTestId('claude-signin-start')).toBeNull();
    expect(screen.getByTestId('connect-close')).toHaveTextContent('Done');
  });
});
