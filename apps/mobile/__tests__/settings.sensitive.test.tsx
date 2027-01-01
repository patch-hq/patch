// Settings → Agent → Sensitive actions and the Always allowed list (spec/10 § Callers).

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, usePresenceStore } from '@patch/client';
import { SENSITIVE_ACTIONS_PROTOCOL } from '@patch/wire';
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
import { seedSettings, settingsFixture } from './testUtils/settingsFixtures';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
mockClientApi({
  settings: vi.fn(),
  setPreferences: vi.fn(),
  models: vi.fn(),
  permissionAllowances: vi.fn(),
  removePermissionAllowance: vi.fn(),
});

async function open() {
  const r = renderRN(<SettingsPageView pageId="agent" />);
  await flush();
  return r.root;
}
type Root = Awaited<ReturnType<typeof open>>;
const press = async (root: Root, id: string): Promise<void> => {
  await actAsync(() => findHost(root, byTestId(id)).props['onPress']());
  await flush();
};
const answerAlert = async (text: string): Promise<void> => {
  await actAsync(() => __getLastAlert()!.buttons!.find((b) => b.text === text)!.onPress!());
  await flush();
};

beforeEach(() => {
  __clearLastAlert();
  usePresenceStore.setState({ serverProtocol: SENSITIVE_ACTIONS_PROTOCOL });
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: [] });
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  vi.mocked(api.permissionAllowances).mockReset().mockResolvedValue({ allowances: [] });
  vi.mocked(api.removePermissionAllowance).mockReset().mockResolvedValue(undefined);
  seedSettings();
});

describe('Sensitive actions (phone)', () => {
  it('Always allow warns first: Cancel saves nothing, confirming saves it', async () => {
    const root = await open();
    await press(root, 'sensitive-actions-always');
    expect(__getLastAlert()).toMatchObject({ title: 'Let agents do anything in Patch?' });
    await answerAlert('Cancel');
    expect(api.setPreferences).not.toHaveBeenCalled();
    await press(root, 'sensitive-actions-always');
    await answerAlert('Always allow');
    expect(api.setPreferences).toHaveBeenCalledOnce();
    expect(api.setPreferences).toHaveBeenCalledWith({ sensitiveActions: 'always' });
  });

  it('Off saves at once', async () => {
    const root = await open();
    await press(root, 'sensitive-actions-off');
    expect(__getLastAlert()).toBeNull();
    expect(api.setPreferences).toHaveBeenCalledWith({ sensitiveActions: 'off' });
  });

  it('says so on a server too old to have it, with no control', async () => {
    usePresenceStore.setState({ serverProtocol: SENSITIVE_ACTIONS_PROTOCOL - 1 });
    const root = await open();
    expect(hasText(root, 'This server is too old to show this.')).toBe(true);
    expect(queryHost(root, byTestId('sensitive-actions-always'))).toBeNull();
    expect(api.permissionAllowances).not.toHaveBeenCalled();
  });
});

describe('Work started by webhooks (phone)', () => {
  it('warns before it follows the settings', async () => {
    const root = await open();
    await press(root, 'outside-content-settings');
    expect(__getLastAlert()).toMatchObject({ title: 'Let webhooks start work without asking?' });
    expect(api.setPreferences).not.toHaveBeenCalled();
    await answerAlert('Use my settings');
    expect(api.setPreferences).toHaveBeenCalledWith({ outsideContent: 'settings' });
  });
});

describe('Always allowed (phone)', () => {
  it('is not there while nothing is allowed', async () => {
    expect(hasText(await open(), 'Always allowed')).toBe(false);
  });

  it('names a chat with no name as the chat list does', async () => {
    vi.mocked(api.permissionAllowances).mockResolvedValue({
      allowances: [{ chatId: 'c1', areas: ['jobs'] }],
    });
    expect(hasText(await open(), 'New chat')).toBe(true);
  });

  it('removes an area from a chat, and goes with the last one', async () => {
    vi.mocked(api.permissionAllowances).mockResolvedValue({
      allowances: [{ chatId: 'c1', name: 'Nightly PR sweep', areas: ['other-chats'] }],
    });
    const root = await open();
    expect(hasText(root, 'Nightly PR sweep')).toBe(true);
    expect(hasText(root, 'Other chats')).toBe(true);
    await press(root, 'allowance-remove-c1-other-chats');
    expect(api.removePermissionAllowance).toHaveBeenCalledWith('c1', 'other-chats');
    expect(hasText(root, 'Always allowed')).toBe(false);
  });
});
