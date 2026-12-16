// Settings → Computer use: the "Patch is using your computer" state with its
// hands-off copy and Stop, the idle states, and each host's Screen control.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { usePresenceStore } from '../stores/presenceStore.js';
import { setActiveWs } from '../api/ws.js';
import { json, makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

describe('Settings → Computer use', () => {
  it('says plainly that Patch is using the computer, asks for hands off, and Stop cancels', async () => {
    let active = true;
    const stops: string[] = [];
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => {
        if (u.endsWith('/api/browser-use/d1/stop') && init?.method === 'POST') {
          stops.push(u);
          active = false;
          return json({ hostId: 'd1', name: 'Mac', active: false, tabs: 0, closed: 2 });
        }
        if (u.endsWith('/api/browser-use')) {
          return json({
            hosts: [
              active
                ? { hostId: 'd1', name: 'Mac', active: true, actionLabel: 'Clicking', tabs: 1 }
                : { hostId: 'd1', name: 'Mac', active: false, tabs: 0 },
            ],
          });
        }
        return null;
      }),
    );
    renderSettings('/settings/computer');
    expect(await screen.findByTestId('computer-use-active')).toHaveTextContent(
      'Patch is using Mac right now',
    );
    expect(
      screen.getByText('Clicking. Touching the mouse or keyboard pauses it.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('computer-use-stop'));
    await waitFor(() => expect(stops).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('computer-use-active')).toBeNull());
    expect(await screen.findByText('Patch isn’t using this computer')).toBeInTheDocument();
  });

  it('idle with windows left open offers to close them', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u) =>
        u.endsWith('/api/browser-use')
          ? json({ hosts: [{ hostId: 'd1', name: 'Mac', active: false, tabs: 2 }] })
          : null,
      ),
    );
    renderSettings('/settings/computer');
    expect(await screen.findByText(/2 browser windows left open/)).toBeInTheDocument();
    expect(screen.getByTestId('computer-use-stop')).toHaveTextContent('Close windows');
    expect(screen.queryByTestId('computer-use-active')).toBeNull();
  });

  it('a host that does not answer is shown as unchecked, never as idle', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u) =>
        u.endsWith('/api/browser-use')
          ? json({ hosts: [{ hostId: 'd1', name: 'Mac', error: 'did not answer' }] })
          : null,
      ),
    );
    renderSettings('/settings/computer');
    expect(await screen.findByText('Couldn’t check')).toBeInTheDocument();
    expect(screen.getByText('did not answer')).toBeInTheDocument();
    expect(screen.queryByText('Patch isn’t using this computer')).toBeNull();
  });

  const SCREEN = { platform: 'darwin', mode: 'ask', reach: 'full', active: false };

  it('labels the host with its OS and sets its Screen control mode', async () => {
    const puts: Array<{ url: string; body: unknown }> = [];
    let mode = 'ask';
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => {
        if (u.endsWith('/api/browser-use/d1/screen-mode') && init?.method === 'PUT') {
          puts.push({ url: u, body: JSON.parse(String(init.body)) });
          mode = 'enabled';
          return json({
            hostId: 'd1',
            name: 'Mac',
            active: false,
            tabs: 0,
            screen: { ...SCREEN, mode },
          });
        }
        if (u.endsWith('/api/browser-use')) {
          return json({
            hosts: [
              { hostId: 'd1', name: 'Mac', active: false, tabs: 0, screen: { ...SCREEN, mode } },
            ],
          });
        }
        return null;
      }),
    );
    renderSettings('/settings/computer');
    const select = (await screen.findByTestId('screen-control-mode')) as HTMLSelectElement;
    expect(screen.getByText('Mac · macOS')).toBeInTheDocument();
    expect(select.value).toBe('ask');
    expect([...select.options].map((o) => o.text)).toEqual([
      'Fully enabled',
      'Ask when in use',
      'Always ask',
      'Disabled',
    ]);
    fireEvent.change(select, { target: { value: 'enabled' } });
    await waitFor(() =>
      expect(puts).toEqual([
        { url: expect.stringContaining('/d1/screen-mode'), body: { mode: 'enabled' } },
      ]),
    );
    await waitFor(() =>
      expect((screen.getByTestId('screen-control-mode') as HTMLSelectElement).value).toBe(
        'enabled',
      ),
    );
  });

  it('names a missing permission and opens System Settings for it', async () => {
    const opens: string[] = [];
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => {
        if (u.endsWith('/api/browser-use/d1/open-permission') && init?.method === 'POST') {
          opens.push(u);
          return json({ hostId: 'd1', name: 'Mac', active: false, tabs: 0, screen: SCREEN });
        }
        if (u.endsWith('/api/browser-use')) {
          return json({
            hosts: [
              {
                hostId: 'd1',
                name: 'Mac',
                active: false,
                tabs: 0,
                screen: {
                  ...SCREEN,
                  reach: 'none',
                  blocked: {
                    permission: 'accessibility',
                    label: 'Accessibility',
                    canOpenSettings: true,
                  },
                },
              },
            ],
          });
        }
        return null;
      }),
    );
    renderSettings('/settings/computer');
    const blocked = await screen.findByTestId('screen-control-blocked');
    expect(blocked).toHaveTextContent('Accessibility');
    expect(blocked).toHaveTextContent('Turn on Patch Host in Privacy & Security → Accessibility');
    fireEvent.click(screen.getByTestId('screen-control-open-settings'));
    await waitFor(() => expect(opens).toHaveLength(1));
  });

  it('a host with no desktop says so and offers no mode; an older host has no Screen control row', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u) =>
        u.endsWith('/api/browser-use')
          ? json({
              hosts: [
                {
                  hostId: 'd1',
                  name: 'Box',
                  active: false,
                  tabs: 0,
                  screen: { ...SCREEN, platform: 'linux', reach: 'none' },
                },
                { hostId: 'd2', name: 'Old', active: false, tabs: 0 },
              ],
            })
          : null,
      ),
    );
    renderSettings('/settings/computer');
    const box = await screen.findByTestId('computer-use-d1');
    expect(box).toHaveTextContent('Box · Linux');
    expect(box).toHaveTextContent('No screen available');
    expect(box.querySelector('[data-testid="screen-control-mode"]')).toBeNull();
    const old = screen.getByTestId('computer-use-d2');
    expect(old.querySelector('[data-testid="screen-control-row"]')).toBeNull();
    expect(old).toHaveTextContent('Patch isn’t using this computer');
  });
});
