// The account's time zone against this device's (spec/14 § Time zone): the
// first surface sets it, a device somewhere else offers to switch, and "Not
// now" holds for that zone until the device moves to another.

import { usePreferencesStore, requirePreferences } from '@patch/client';
import type { AccountPreferences } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

let deviceZone = 'Europe/London';
vi.mock('@patch/wire', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@patch/wire')>()),
  runtimeTimeZone: () => deviceZone,
}));

import { TimeZoneOffer } from '../components/TimeZoneOffer.js';
import { SettingsPageView } from '../routes/settings/SettingsPageView.js';
import { SettingsFrame } from './helpers/settingsFrame.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '@patch/client';
import { sharedState } from './sharedHelpers.js';
import { readAppCssResolved } from '../styles/readAppCss.js';

function account(timezone: string): void {
  usePreferencesStore.getState().apply(sharedState({ settings: { timezone } }));
}

let saved: Array<Record<string, unknown>>;

beforeEach(() => {
  window.localStorage.clear();
  saved = [];
  vi.spyOn(api, 'setPreferences').mockImplementation(async (patch) => {
    saved.push(patch);
    const preferences = {
      ...requirePreferences(),
      ...patch,
    } as AccountPreferences;
    return { preferences };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TimeZoneOffer', () => {
  it('first run: no zone set, so this surface sets its own without asking', async () => {
    deviceZone = 'Europe/London';
    account('');
    render(<TimeZoneOffer />);
    await waitFor(() => expect(saved).toEqual([{ timezone: 'Europe/London' }]));
    expect(screen.queryByTestId('timezone-offer')).toBeNull();
    expect(requirePreferences().timezone).toBe('Europe/London');
  });

  it('a device in the account zone shows nothing', () => {
    deviceZone = 'Europe/London';
    account('Europe/London');
    render(<TimeZoneOffer />);
    expect(screen.queryByTestId('timezone-offer')).toBeNull();
    expect(saved).toEqual([]);
  });

  it('a device in another zone offers it, and Update makes it the account zone', async () => {
    deviceZone = 'Europe/Paris';
    account('Europe/London');
    render(<TimeZoneOffer />);
    expect(screen.getByTestId('timezone-offer')).toHaveTextContent(
      'Your computer is on Europe/Paris. Use that for Patch?',
    );
    fireEvent.click(screen.getByTestId('timezone-offer-update'));
    await waitFor(() => expect(saved).toEqual([{ timezone: 'Europe/Paris' }]));
    await waitFor(() => expect(screen.queryByTestId('timezone-offer')).toBeNull());
  });

  it('is pinned to the top of the window, never the bottom where the composer Send button is', () => {
    const rule = /\.tz-offer\s*\{([^{}]*)\}/.exec(readAppCssResolved())?.[1] ?? '';
    expect(rule).toMatch(/position:\s*fixed/);
    expect(rule).toMatch(/\btop:/);
    expect(rule).not.toMatch(/\bbottom:/);
  });

  it('Not now is remembered for that zone, and asked again when the zone changes', () => {
    deviceZone = 'Europe/Paris';
    account('Europe/London');
    const first = render(<TimeZoneOffer />);
    fireEvent.click(screen.getByTestId('timezone-offer-not-now'));
    expect(screen.queryByTestId('timezone-offer')).toBeNull();
    expect(saved).toEqual([]);
    first.unmount();

    // Opened again in the same place: still quiet.
    const second = render(<TimeZoneOffer />);
    expect(screen.queryByTestId('timezone-offer')).toBeNull();
    second.unmount();

    // Somewhere else again: the question comes back.
    deviceZone = 'Asia/Tokyo';
    render(<TimeZoneOffer />);
    expect(screen.getByTestId('timezone-offer')).toHaveTextContent('Asia/Tokyo');
  });
});

describe('Settings → Account time zone', () => {
  it('shows the account zone and writes the one picked', async () => {
    account('Europe/London');
    vi.spyOn(api, 'me').mockResolvedValue({
      account: { accountId: 'a' },
      surface: { surfaceId: 's', label: 'x' },
    } as never);
    vi.spyOn(api, 'healthz').mockResolvedValue({ gitSha: 'x' } as never);
    vi.spyOn(api, 'relay').mockResolvedValue({ enabled: false } as never);
    render(
      <SettingsFrame>
        <QueryClientProvider client={new QueryClient()}>
          <SettingsPageView pageId="account" />
        </QueryClientProvider>
      </SettingsFrame>,
    );
    const select = screen.getByTestId('timezone-select') as HTMLSelectElement;
    expect(select.value).toBe('Europe/London');
    fireEvent.change(select, { target: { value: 'America/New_York' } });
    await waitFor(() => expect(saved).toEqual([{ timezone: 'America/New_York' }]));
  });
});
