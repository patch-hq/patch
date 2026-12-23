// Settings → Tools (design/settings-redesign): the account's MCP servers —
// Patch built in, then each shared server with its switches — and the edit
// screen (name, command line, KEY=VALUE env, Remove). Every change sends the
// WHOLE list to the server, validated first; there is no host to pick, and a
// host that cannot run a server is named only as a problem.

import { requirePreferences } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { ClaudeMcpEntry, McpServerConfig } from '@patch/wire';
import { ClaudeMcpEditor } from '../src/components/settings/mcp/ClaudeMcpEditor';
import { McpServerEditor } from '../src/components/settings/mcp/McpServerEditor';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
} from './testUtils/render';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { api } from '../src/api/rest';
import { reportHost, resetHosts, seedSettings, putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

const wsMock = { send: vi.fn(), safeSend: vi.fn() };
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));

mockClientApi({ setPreferences: vi.fn(), setMcpToken: vi.fn(), clearMcpToken: vi.fn() });

const playwright: McpServerConfig = {
  name: 'playwright',
  command: 'npx',
  args: ['@playwright/mcp', '--headless'],
  env: {},
  enabled: true,
  voice: false,
  voiceOff: [],
};
const devtools: McpServerConfig = {
  name: 'chrome-devtools',
  command: 'npx',
  args: ['chrome-devtools-mcp'],
  env: { DEBUG: '1' },
  enabled: false,
  voice: false,
  voiceOff: [],
};

let mounted: ReactTestRenderer[] = [];
function render(el: React.ReactElement): ReactTestRenderer {
  const r = renderRN(el);
  mounted.push(r);
  return r;
}

function seed(preferences: Record<string, unknown>): void {
  const data = seedSettings();
  putSettings({ ...data, preferences: { ...data.preferences, ...preferences } });
}

const sent = (): Record<string, unknown> | undefined =>
  vi.mocked(api.setPreferences).mock.calls[0]?.[0] as Record<string, unknown> | undefined;

beforeEach(() => {
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (p) => ({
      preferences: { ...requirePreferences(), ...p },
    }));
  __clearLastAlert();
  __resetRouterMock();
  resetHosts();
  seed({ harnessMcpServers: [playwright, devtools] });
});
afterEach(() => {
  for (const r of mounted) r.unmount();
  mounted = [];
});

function pressAlert(text: string): void {
  __getLastAlert()!
    .buttons!.find((b) => b.text === text)!
    .onPress?.();
}

describe('MCP page', () => {
  it('lists Patch, built in, then the account’s servers in order', () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    const rows = findAllHost(r.root, (i) =>
      /^mcp-server-[^-]+(-[a-z]+)*$/.test(String(i.props.testID)),
    )
      .map((i) => String(i.props.testID))
      .filter((id) => !/-(enabled|voice|summary)$/.test(id));
    expect(rows).toEqual([
      'mcp-server-patch',
      'mcp-server-playwright',
      'mcp-server-chrome-devtools',
    ]);
    expect(textOf(findHost(r.root, byTestId('mcp-server-patch')))).toContain('Built-in');
    expect(textOf(findHost(r.root, byTestId('mcp-server-playwright')))).toContain(
      'npx @playwright/mcp --headless',
    );
    expect(findHost(r.root, byTestId('mcp-server-playwright-enabled')).props.value).toBe(true);
    expect(findHost(r.root, byTestId('mcp-server-chrome-devtools-enabled')).props.value).toBe(
      false,
    );
  });

  it('a switch sends the whole list with that one server flipped', async () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-server-chrome-devtools-enabled')).props.onValueChange(true),
    );
    expect(sent()).toEqual({ harnessMcpServers: [playwright, { ...devtools, enabled: true }] });
  });

  it('has no host picker, and needs no host online', () => {
    reportHost('d1', { hostName: 'laptop' }, false);
    reportHost('d2', { hostName: 'mac' });
    const r = render(<SettingsPageView pageId="mcp" />);
    expect(queryHost(r.root, byTestId('host-switcher'))).toBeNull();
    expect(findHost(r.root, byTestId('mcp-server-playwright-enabled')).props.disabled).toBeFalsy();
  });

  it("says on the server's row why no host could read it", () => {
    const quiet = render(<SettingsPageView pageId="mcp" />);
    expect(queryHost(quiet.root, byTestId('mcp-server-playwright-problem'))).toBeNull();
    reportHost('d1', {
      hostName: 'laptop',
      mcpTools: { playwright: { error: "Can't start: npx isn't installed" } },
    });
    const r = render(<SettingsPageView pageId="mcp" />);
    expect(textOf(findHost(r.root, byTestId('mcp-server-playwright-problem')))).toBe(
      "Can't start: npx isn't installed",
    );
  });

  it('tapping a server opens it; Add server opens an empty one', () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    findHost(r.root, byTestId('mcp-server-playwright')).props.onPress();
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/settings/mcp-server',
      params: { name: 'playwright' },
    });
    findHost(r.root, byTestId('mcp-add')).props.onPress();
    expect(routerMock.push).toHaveBeenLastCalledWith({ pathname: '/settings/mcp-server' });
  });
});

describe('MCP server editor', () => {
  it('opens an existing server as its name, command line and env lines', () => {
    const r = render(<McpServerEditor name="chrome-devtools" />);
    expect(findHost(r.root, byTestId('mcp-editor-name')).props.value).toBe('chrome-devtools');
    expect(findHost(r.root, byTestId('mcp-editor-command')).props.value).toBe(
      'npx chrome-devtools-mcp',
    );
    expect(findHost(r.root, byTestId('mcp-editor-env')).props.value).toBe('DEBUG=1');
  });

  it('Save sends the whole list with this one replaced, then goes back', async () => {
    const r = render(<McpServerEditor name="playwright" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-editor-command')).props.onChangeText('npx @playwright/mcp'),
    );
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-env')).props.onChangeText('X=1'));
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(sent()).toEqual({
      harnessMcpServers: [{ ...playwright, args: ['@playwright/mcp'], env: { X: '1' } }, devtools],
    });
    expect(routerMock.back).toHaveBeenCalledTimes(1);
  });

  it('adds a new server at the end', async () => {
    const r = render(<McpServerEditor name={null} />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Add server');
    expect(queryHost(r.root, byTestId('mcp-editor-remove'))).toBeNull();
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-name')).props.onChangeText('fs'));
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-editor-command')).props.onChangeText('npx fs-mcp /tmp'),
    );
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(sent()!.harnessMcpServers).toEqual([
      playwright,
      devtools,
      {
        name: 'fs',
        command: 'npx',
        args: ['fs-mcp', '/tmp'],
        env: {},
        enabled: true,
        voice: true,
        voiceOff: [],
      },
    ]);
  });

  it('an invalid server is refused in words and nothing is sent', async () => {
    const r = render(<McpServerEditor name={null} />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-editor-name')).props.onChangeText('playwright'),
    );
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-command')).props.onChangeText('x'));
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('mcp-editor-error')))).toBe(
      'MCP server names must be unique',
    );
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-name')).props.onChangeText('patch'));
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('mcp-editor-error')))).toMatch(/reserved/);
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-name')).props.onChangeText('ok'));
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-env')).props.onChangeText('junk'));
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(textOf(findHost(r.root, byTestId('mcp-editor-error')))).toMatch(/KEY=VALUE/);
    expect(api.setPreferences).not.toHaveBeenCalled();
    expect(routerMock.back).not.toHaveBeenCalled();
  });

  it('Remove asks first; confirming sends the list without it', async () => {
    const r = render(<McpServerEditor name="playwright" />);
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-remove')).props.onPress());
    expect(__getLastAlert()?.title).toBe('Remove playwright?');
    pressAlert('Cancel');
    expect(api.setPreferences).not.toHaveBeenCalled();
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-remove')).props.onPress());
    await actAsync(() => pressAlert('Remove'));
    expect(sent()).toEqual({ harnessMcpServers: [devtools] });
    expect(routerMock.back).toHaveBeenCalledTimes(1);
  });

  it('Cancel goes back without sending', async () => {
    const r = render(<McpServerEditor name="playwright" />);
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-cancel')).props.onPress());
    expect(routerMock.back).toHaveBeenCalledTimes(1);
    expect(api.setPreferences).not.toHaveBeenCalled();
  });

  it('says why it cannot edit: the server is gone', () => {
    const r = render(<McpServerEditor name="gone" />);
    expect(textOf(findHost(r.root, byTestId('mcp-editor-unavailable')))).toBe(
      'gone is no longer listed',
    );
  });
});

describe('tools for the voice', () => {
  const home: McpServerConfig = {
    name: 'home',
    url: 'http://ha.local:8123/api/mcp',
    enabled: true,
    voice: true,
    voiceOff: ['TurnOff'],
  };
  beforeEach(() => {
    seed({
      harnessMcpServers: [home],
      voiceToolGroupsOff: ['timers'],
      agentToolGroupsOff: ['timers'],
    });
    reportHost('d1', {
      hostName: 'laptop',
      mcpTools: {
        home: {
          tools: [
            { name: 'GetState', description: 'Read an entity' },
            { name: 'TurnOff', description: 'Turn something off' },
          ],
        },
      },
    });
  });

  it('says how many tools a server has and how many are off, and counts the total', async () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    expect(textOf(findHost(r.root, byTestId('mcp-server-home')))).toContain(
      '2 tools · 1 turned off for the voice',
    );
    expect(textOf(findHost(r.root, byTestId('mcp-voice-count')))).toContain('The voice has');
  });

  it('a server has its own Voice and Agent switches', async () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-server-home-voice')).props.onValueChange(false),
    );
    expect(sent()).toEqual({ harnessMcpServers: [{ ...home, voice: false }] });
  });

  it('a built-in group has a Voice switch', async () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-group-chats-voice')).props.onValueChange(false),
    );
    expect(sent()).toEqual({ voiceToolGroupsOff: ['timers', 'chats'] });
  });

  it('a built-in group has an Agent switch; a group with no agent tools has none', async () => {
    const r = render(<SettingsPageView pageId="mcp" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-group-chats-enabled')).props.onValueChange(false),
    );
    expect(sent()).toEqual({ agentToolGroupsOff: ['timers', 'chats'] });
    expect(r.root.findAll((n) => n.props?.testID === 'mcp-group-tasks-enabled')).toHaveLength(0);
  });

  it('the editor switches a tool off by name and saves only the off list', async () => {
    const r = render(<McpServerEditor name="home" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-tool-GetState-voice')).props.onValueChange(false),
    );
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(sent()).toEqual({ harnessMcpServers: [{ ...home, voiceOff: ['TurnOff', 'GetState'] }] });
  });
  it('saves the server’s token with the form, write-only, by address', async () => {
    vi.mocked(api.setMcpToken).mockResolvedValue({
      version: 2,
      settings: requirePreferences(),
      secrets: { claude: [], codex: [], providerKeys: [], mcpTokens: [home.url] },
      hosts: [],
    } as never);
    const r = render(<McpServerEditor name="home" />);
    const input = findHost(r.root, byTestId('mcp-token-input'));
    expect(input.props.secureTextEntry).toBe(true);
    await actAsync(() => input.props.onChangeText(' ha-123 '));
    expect(api.setMcpToken).not.toHaveBeenCalled();
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(api.setMcpToken).toHaveBeenCalledWith(home.url, 'ha-123');
  });
  it('saving with the token field empty leaves the held token alone', async () => {
    vi.mocked(api.setMcpToken).mockClear();
    const r = render(<McpServerEditor name="home" />);
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(api.setMcpToken).not.toHaveBeenCalled();
  });
});

describe('Claude Code servers', () => {
  const NOTES: ClaudeMcpEntry = {
    name: 'notes',
    origin: { file: 'project', folder: '/work/app' },
    server: { command: 'npx', args: ['notes-mcp'], env: {} },
    on: true,
  };
  const WIKI: ClaudeMcpEntry = {
    name: 'wiki',
    origin: { file: 'claude' },
    server: { command: 'npx', args: ['mcp-remote', 'https://wiki.example.com/mcp'], env: {} },
    remoteUrl: 'https://wiki.example.com/mcp',
    on: true,
  };

  beforeEach(() => wsMock.send.mockClear());

  it('is a group per host with servers, each row with its state, scope and address', () => {
    reportHost('d1', {
      hostName: 'mac',
      claudeMcp: [NOTES],
      mcpTools: { notes: { tools: [{ name: 'a', description: '' }] } },
    });
    reportHost('d2', { hostName: 'laptop', claudeMcp: [] });
    const r = render(<SettingsPageView pageId="mcp" />);
    expect(textOf(findHost(r.root, byTestId('mcp-claude-d1')))).toContain('Claude Code · mac');
    expect(queryHost(r.root, byTestId('mcp-claude-d2'))).toBeNull();
    const row = textOf(findHost(r.root, byTestId('mcp-claude-d1-notes')));
    expect(row).toContain('1 tool');
    expect(row).toContain('Project app');
    expect(row).toContain('npx notes-mcp');
  });

  it('a switch is that host’s, by name', async () => {
    reportHost('d1', { hostName: 'mac', claudeMcp: [NOTES] });
    const r = render(<SettingsPageView pageId="mcp" />);
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-claude-d1-notes-enabled')).props.onValueChange(false),
    );
    expect(wsMock.send).toHaveBeenCalledWith({
      type: 'host.settings',
      hostId: 'd1',
      claudeMcpSet: { name: 'notes', on: false },
    });
  });

  it('a remote server waiting for sign-in has its switch off and disabled, and offers Sign in', () => {
    reportHost('d1', {
      hostName: 'mac',
      claudeMcp: [WIKI],
      mcpTools: { wiki: { needsAuth: true } },
    });
    const r = render(<SettingsPageView pageId="mcp" />);
    const toggle = findHost(r.root, byTestId('mcp-claude-d1-wiki-enabled'));
    expect([toggle.props.value, toggle.props.disabled]).toEqual([false, true]);
    expect(textOf(findHost(r.root, byTestId('mcp-claude-d1-wiki')))).toContain('Needs sign-in');
    expect(findHost(r.root, byTestId('mcp-signin'))).toBeTruthy();
  });

  it('tapping a row opens it for that host, in its scope', () => {
    reportHost('d1', { hostName: 'mac', claudeMcp: [NOTES] });
    const r = render(<SettingsPageView pageId="mcp" />);
    findHost(r.root, byTestId('mcp-claude-d1-notes')).props.onPress();
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/settings/claude-mcp-server',
      params: { hostId: 'd1', name: 'notes', file: 'project', folder: '/work/app' },
    });
  });

  it('the editor saves to that host in the scope it came from, and removes after asking', async () => {
    reportHost('d1', { hostName: 'mac', claudeMcp: [NOTES] });
    const r = render(
      <ClaudeMcpEditor hostId="d1" name="notes" file="project" folder="/work/app" />,
    );
    await actAsync(() =>
      findHost(r.root, byTestId('mcp-editor-command')).props.onChangeText('node notes.js'),
    );
    await actAsync(() => findHost(r.root, byTestId('mcp-editor-save')).props.onPress());
    expect(wsMock.send).toHaveBeenLastCalledWith({
      type: 'host.claude_mcp_save',
      hostId: 'd1',
      name: 'notes',
      origin: { file: 'project', folder: '/work/app' },
      server: { command: 'node', args: ['notes.js'], env: {} },
    });
    findHost(r.root, byTestId('mcp-editor-remove')).props.onPress();
    pressAlert('Remove');
    expect(wsMock.send).toHaveBeenLastCalledWith({
      type: 'host.claude_mcp_remove',
      hostId: 'd1',
      name: 'notes',
      origin: { file: 'project', folder: '/work/app' },
    });
  });
});
