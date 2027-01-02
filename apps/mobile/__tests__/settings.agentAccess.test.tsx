// Settings → Agent access (spec/10 § Agent access, spec/15 § Settings tab): the four groups, each computer's screen
// setting, the mode new chats start in, and where the server is too old to have any of it.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, usePresenceStore } from '@patch/client';
import { AGENT_ACCESS_PROTOCOL } from '@patch/wire';
import { DEFAULT_AGENT_ACCESS } from '@patch/wire/access';
import { SettingsPageView } from '../src/components/settings/PageView';
import { __clearLastAlert, __getLastAlert } from './stubs/react-native';
import {
  actAsync,
  byTestId,
  findHost,
  flush,
  hasText,
  queryHost,
  renderRN,
} from './testUtils/render';
import { mockClientApi } from './testUtils/mockClientApi';
import { seedSettings, settingsFixture, signedInShared } from './testUtils/settingsFixtures';

const send = vi.hoisted(() => vi.fn());
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
mockClientApi({
  settings: vi.fn(),
  setPreferences: vi.fn(),
  models: vi.fn(),
  computerUse: vi.fn(),
  setScreenMode: vi.fn(),
});

async function open() {
  const r = renderRN(<SettingsPageView pageId="agent-access" />);
  await flush();
  return r.root;
}
type Root = Awaited<ReturnType<typeof open>>;
const press = async (root: Root, id: string): Promise<void> => {
  await actAsync(() => findHost(root, byTestId(id)).props['onPress']());
  await flush();
};
const choose = async (root: Root, row: string, value: string): Promise<void> => {
  await press(root, row);
  await press(root, `${row}-option-${value}`);
};
const answerAlert = async (text: string): Promise<void> => {
  await actAsync(() => __getLastAlert()!.buttons!.find((b) => b.text === text)!.onPress!());
  await flush();
};

beforeEach(() => {
  __clearLastAlert();
  usePresenceStore.setState({ serverProtocol: AGENT_ACCESS_PROTOCOL });
  const fixture = settingsFixture({
    shared: signedInShared(),
    preferences: {
      ...settingsFixture().preferences,
      agentAccess: DEFAULT_AGENT_ACCESS,
      permissionModes: {},
    },
  });
  vi.mocked(api.settings).mockReset().mockResolvedValue(fixture);
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: [] });
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({ preferences: { ...fixture.preferences, ...patch } }));
  vi.mocked(api.computerUse)
    .mockReset()
    .mockResolvedValue({
      hosts: [
        { hostId: 'h1', name: 'Laptop', screen: { mode: 'ask-when-in-use', reach: 'full' } },
        { hostId: 'h2', name: 'Home server' },
      ],
    } as never);
  vi.mocked(api.setScreenMode)
    .mockReset()
    .mockResolvedValue({ hostId: 'h1' } as never);
  seedSettings(fixture);
});

describe('Agent access (phone)', () => {
  it('shows each group’s saved choice, and choosing one writes agentAccess', async () => {
    const root = await open();
    expect(hasText(findHost(root, byTestId('access-patch')), 'Ask')).toBe(true);
    await choose(root, 'access-patch', 'off');
    expect(api.setPreferences).toHaveBeenCalledWith({
      agentAccess: { ...DEFAULT_AGENT_ACCESS, patch: 'off' },
    });
  });

  it('heads each group of rows with what it is about', async () => {
    const root = await open();
    for (const title of [
      'Agents can',
      'Use the screen, mouse and keyboard',
      'Files and commands in new chats',
      'Trusted folders',
    ])
      expect(hasText(root, title), title).toBe(true);
  });

  it('Allow on accounts, keys and devices asks first: Cancel saves nothing, confirming saves it', async () => {
    const root = await open();
    await choose(root, 'access-accounts', 'allow');
    expect(__getLastAlert()).toMatchObject({
      title: 'Let agents change accounts, keys and devices without asking?',
    });
    await answerAlert('Cancel');
    expect(api.setPreferences).not.toHaveBeenCalled();
    await choose(root, 'access-accounts', 'allow');
    await answerAlert('Allow');
    expect(api.setPreferences).toHaveBeenCalledWith({
      agentAccess: { ...DEFAULT_AGENT_ACCESS, accounts: 'allow' },
    });
  });

  it('sets each computer’s screen control from the same list, and leaves out one without it', async () => {
    const root = await open();
    expect(queryHost(root, byTestId('access-screen-h2'))).toBeNull();
    await choose(root, 'screen-control-mode-h1', 'ask');
    expect(api.setScreenMode).toHaveBeenCalledWith('h1', 'ask');
  });

  it('says so when no computer has screen control, and why one could not be checked', async () => {
    vi.mocked(api.computerUse).mockResolvedValue({
      hosts: [{ hostId: 'h2', name: 'Server' }],
    } as never);
    expect(hasText(await open(), 'No computer has screen control')).toBe(true);
    vi.mocked(api.computerUse).mockResolvedValue({
      hosts: [{ hostId: 'h2', name: 'Server', error: 'It did not answer' }],
    } as never);
    expect(hasText(findHost(await open(), byTestId('access-screen-h2')), 'It did not answer')).toBe(
      true,
    );
  });

  it('sets the mode new chats start in for a provider', async () => {
    const root = await open();
    await press(root, 'access-files-mode-claude');
    await press(root, 'access-files-mode-claude-option-default');
    expect(api.setPreferences).toHaveBeenCalledWith({
      permissionModes: expect.objectContaining({ claude: 'default' }),
    });
  });

  it('lists each computer’s trusted folders, and Remove sends to that computer', async () => {
    usePresenceStore.setState({
      connection: 'connected',
      hosts: {
        h1: {
          hostId: 'h1',
          online: true,
          host: { hostName: 'Laptop', trustedFolders: ['/home/tom/app'] },
        },
      },
    } as never);
    const root = await open();
    expect(hasText(findHost(root, byTestId('access-folder-h1')), 'app')).toBe(true);
    await press(root, 'access-folder-remove-h1');
    expect(send).toHaveBeenCalledWith({
      type: 'host.trusted_folder_remove',
      hostId: 'h1',
      path: '/home/tom/app',
    });
    expect(queryHost(root, byTestId('access-folder-add'))).not.toBeNull();
  });

  it('shows Work started by webhooks after the four groups', async () => {
    const root = await open();
    await press(root, 'outside-content');
    await press(root, 'outside-content-option-settings');
    expect(__getLastAlert()).toMatchObject({ title: 'Let webhooks start work without asking?' });
    await answerAlert('Use my settings');
    expect(api.setPreferences).toHaveBeenCalledWith({ outsideContent: 'settings' });
  });

  it('says so on a server too old to have it, with no control', async () => {
    usePresenceStore.setState({ serverProtocol: AGENT_ACCESS_PROTOCOL - 1 });
    const root = await open();
    expect(hasText(root, 'This server is too old to show this.')).toBe(true);
    expect(queryHost(root, byTestId('access-patch'))).toBeNull();
  });
});
