// Settings → Server (spec/14 § Server, spec/15 § Settings → Server): the machine,
// version and size of the server's chat records, the last answer kept for when
// the server cannot be reached.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  byLabel,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { usePresenceStore } from '@patch/client';
import { api } from '../src/api/rest';
import { loadCachedServerInfo } from '../src/lib/serverInfoCache';
import { store, SERVER_INFO_KEY } from '../src/lib/credential';
import { seedSettings } from './testUtils/settingsFixtures';
import { SettingsPageView } from '../src/components/settings/PageView';

vi.mock('../src/api/rest', () => {
  class ApiError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return { ApiError, api: { server: vi.fn() } };
});

const INFO = {
  version: '0.9.412',
  machine: 'Mac mini',
  dataDir: '/Users/tom/Library/Application Support/Patch/server/data',
  dataBytes: 1.2 * 1024 ** 3,
};

async function open(): Promise<ReturnType<typeof renderRN>> {
  const r = renderRN(<SettingsPageView pageId="server" />);
  await actAsync(async () => {
    await flush();
  });
  return r;
}

beforeEach(() => {
  vi.mocked(api.server).mockReset();
  seedSettings();
  store().remove(SERVER_INFO_KEY);
});

describe('Settings — Server page', () => {
  it('shows the machine, version, size and folder, and remembers them', async () => {
    vi.mocked(api.server).mockResolvedValue(INFO);
    const r = await open();
    expect(textOf(findHost(r.root, byTestId('server-machine')))).toBe('Mac mini');
    expect(textOf(findHost(r.root, byTestId('server-version')))).toBe('0.9.412');
    expect(textOf(findHost(r.root, byTestId('server-data')))).toBe('1.2 GB');
    expect(textOf(r.root)).toContain(INFO.dataDir);
    expect(loadCachedServerInfo()).toEqual(INFO);
  });

  it('shows the last answer when the server cannot be reached, with the error', async () => {
    store().set(SERVER_INFO_KEY, JSON.stringify(INFO));
    vi.mocked(api.server).mockRejectedValue(new Error('Network request failed'));
    const r = await open();
    expect(textOf(findHost(r.root, byTestId('server-machine')))).toBe('Mac mini');
    expect(textOf(findHost(r.root, byTestId('server-error')))).toBe('Network request failed');
  });

  it('a refusal with nothing held says why and Retry asks again', async () => {
    vi.mocked(api.server).mockRejectedValueOnce(new Error('Server said no'));
    vi.mocked(api.server).mockResolvedValue(INFO);
    const r = await open();
    expect(textOf(findHost(r.root, byTestId('server-error')))).toBe('Server said no');
    await actAsync(() => findHost(r.root, byLabel('Retry')).props.onPress());
    await flush();
    expect(textOf(findHost(r.root, byTestId('server-machine')))).toBe('Mac mini');
    expect(queryHost(r.root, byTestId('server-error'))).toBeNull();
  });

  it('with the link down and nothing held, waits and offers no Retry', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    vi.mocked(api.server).mockReturnValue(new Promise(() => {}));
    const r = await open();
    expect(textOf(findHost(r.root, byTestId('server-error')))).toBe(
      "Opens when you're back online",
    );
    expect(queryHost(r.root, byLabel('Retry'))).toBeNull();
    usePresenceStore.setState({ connection: 'connected' });
  });

  it('shows a dash when the size could not be measured', async () => {
    vi.mocked(api.server).mockResolvedValue({ ...INFO, dataBytes: undefined });
    const r = await open();
    expect(textOf(findHost(r.root, byTestId('server-data')))).toBe('—');
  });

  it('says so when the server is too old to answer', async () => {
    const { ApiError } = await import('../src/api/rest');
    vi.mocked(api.server).mockRejectedValue(new ApiError(404, 'not found', null));
    const r = await open();
    expect(textOf(findHost(r.root, byTestId('server-error')))).toBe(
      'This server is too old to show this.',
    );
    expect(queryHost(r.root, byTestId('server-machine'))).toBeNull();
  });
});
