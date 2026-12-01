import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GettingStartedCard } from '../components/GettingStarted.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { api } from '../api/rest.js';

function renderCard(): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <GettingStartedCard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useUiStore.setState({ guideOpen: false });
  usePreferencesStore.setState({
    preferences: DEFAULT_PREFERENCES,
    loaded: true,
    shared: { secrets: { claude: [], codex: [] } },
  } as never);
  vi.spyOn(api, 'settings').mockResolvedValue({ account: null, devices: [] } as never);
});

describe('getting started card', () => {
  it('counts what is done and opens the panel', async () => {
    usePreferencesStore.setState({
      shared: { secrets: { claude: [{ connected: true }], codex: [] } },
    } as never);
    renderCard();
    expect(await screen.findByTestId('getting-started-count')).toHaveTextContent('1 of 5');
    expect(screen.queryByTestId('getting-started')).toBeNull();
    fireEvent.click(screen.getByTestId('getting-started-card'));
    expect(await screen.findByTestId('getting-started')).toBeInTheDocument();
    expect(screen.getByTestId('guide-connect')).toHaveAttribute('data-done', 'true');
    expect(screen.queryByTestId('guide-go-connect')).toBeNull();
    expect(screen.getByTestId('guide-go-phone')).toHaveTextContent('Pair');
  });

  it('drops a step with its own ×, saved to the account', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    usePreferencesStore.setState({ update });
    renderCard();
    fireEvent.click(await screen.findByTestId('getting-started-card'));
    fireEvent.click(await screen.findByTestId('guide-drop-dictation'));
    expect(update).toHaveBeenCalledWith({ guideStepsDismissed: ['dictation'] });
  });

  it('leaves out dropped steps and counts only the rest', async () => {
    usePreferencesStore.setState({
      preferences: {
        ...DEFAULT_PREFERENCES,
        guideStepsDismissed: ['dictation', 'machine', 'phone'],
      },
    });
    renderCard();
    expect(await screen.findByTestId('getting-started-count')).toHaveTextContent('0 of 2');
  });

  it('hides for good from the card × and from the panel', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    usePreferencesStore.setState({ update });
    renderCard();
    fireEvent.click(await screen.findByTestId('getting-started-hide'));
    expect(update).toHaveBeenCalledWith({ introDismissed: true });
    fireEvent.click(screen.getByTestId('getting-started-card'));
    fireEvent.click(await screen.findByTestId('getting-started-hide-for-good'));
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('is absent once hidden, before preferences load, and when every step is dropped', async () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, introDismissed: true },
    });
    const first = renderCard();
    expect(screen.queryByTestId('getting-started-card')).toBeNull();
    first.unmount();
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: false });
    const second = renderCard();
    expect(screen.queryByTestId('getting-started-card')).toBeNull();
    second.unmount();
    usePreferencesStore.setState({
      loaded: true,
      preferences: {
        ...DEFAULT_PREFERENCES,
        guideStepsDismissed: ['connect', 'chat', 'phone', 'dictation', 'machine'],
      },
    });
    renderCard();
    expect(screen.queryByTestId('getting-started-card')).toBeNull();
  });

  it('opens Settings → Dictation for the dictation step until the setup window exists', async () => {
    renderCard();
    fireEvent.click(await screen.findByTestId('getting-started-card'));
    fireEvent.click(await screen.findByTestId('guide-go-dictation'));
    expect(useUiStore.getState().guideOpen).toBe(false);
  });
});
