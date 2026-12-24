// Settings → Computer use on the phone: the "Patch is using your computer"
// state with hands-off copy and Stop, and the idle states.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __resetRouterMock } from './stubs/expo-router';
import { resetHosts, seedSettings } from './testUtils/settingsFixtures';
import { SettingsPageView } from '../src/components/settings/PageView';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
vi.mock('../src/api/rest', () => ({
  api: { computerUse: vi.fn(), stopComputerUse: vi.fn(), settings: vi.fn() },
}));

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
async function mount(): Promise<R> {
  const r = renderRN(<SettingsPageView pageId="computer" />);
  mounted.push(r);
  await flush();
  return r;
}

beforeEach(() => {
  __resetRouterMock();
  resetHosts();
  seedSettings();
});
afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      /* already gone */
    }
  }
});

describe('Settings → Computer use (phone)', () => {
  it('says Patch is using the computer, and Stop cancels it', async () => {
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValueOnce({
        hosts: [{ hostId: 'd1', name: 'Mac', active: true, actionLabel: 'Clicking', tabs: 1 }],
      })
      .mockResolvedValue({ hosts: [{ hostId: 'd1', name: 'Mac', active: false, tabs: 0 }] });
    vi.mocked(api.stopComputerUse)
      .mockReset()
      .mockResolvedValue({ hostId: 'd1', name: 'Mac', active: false, tabs: 0, closed: 1 });
    const r = await mount();
    expect(textOf(findHost(r.root, byTestId('computer-use-active')))).toContain(
      'Patch is using Mac right now',
    );
    await actAsync(() => {
      findHost(r.root, byTestId('computer-use-stop')).props['onPress']();
    });
    await flush();
    expect(api.stopComputerUse).toHaveBeenCalledWith('d1');
    expect(queryHost(r.root, byTestId('computer-use-active'))).toBeNull();
  });

  it('says You have control of the computer after a take over', async () => {
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue({
        hosts: [
          {
            hostId: 'd1',
            name: 'Mac',
            tabs: 0,
            screen: {
              platform: 'darwin',
              mode: 'enabled',
              reach: 'full',
              active: true,
              driver: 'user',
            },
          },
        ],
      } as never);
    const r = await mount();
    expect(textOf(findHost(r.root, byTestId('computer-use-active')))).toContain(
      'You have control of Mac',
    );
  });

  it('shows the active banner with no driver line from a host that does not report one', async () => {
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue({
        hosts: [
          {
            hostId: 'd1',
            name: 'Mac',
            tabs: 0,
            screen: {
              platform: 'darwin',
              mode: 'enabled',
              reach: 'full',
              active: true,
              actionLabel: 'Clicking',
            },
          },
        ],
      } as never);
    const r = await mount();
    const banner = textOf(findHost(r.root, byTestId('computer-use-active')));
    expect(banner).toContain('Patch is using Mac right now');
    expect(banner).not.toContain('You have control');
  });

  it('shows a host that did not answer as unchecked, not idle', async () => {
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue({ hosts: [{ hostId: 'd1', name: 'Mac', error: 'did not answer' }] });
    const r = await mount();
    expect(textOf(findHost(r.root, byTestId('computer-use-d1')))).toContain('did not answer');
  });
});
