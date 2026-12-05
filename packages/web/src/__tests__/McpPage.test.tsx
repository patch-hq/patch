// Settings → MCP: the MCP servers one host wires into every chat it runs,
// beside Patch's own tools server, which is always on.
//
// Every edit sends the WHOLE list (`host.settings` with `harnessMcpServers`),
// checked against the wire's own `McpServerList` first, so a bad name or a
// duplicate is refused here — with nothing sent — rather than by the host.
// Nothing is patched locally: the list settles on the host's next report.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import type { McpServerConfig } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import {
  envToLines,
  joinCommandLine,
  mcpListProblem,
  parseEnvLines,
  splitCommandLine,
} from '../routes/settings/McpPage.js';
import { reportHost } from './presenceHelpers.js';
import { setActiveWs } from '../api/ws.js';
import { fakeWs, makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';
import { toastText } from './helpers/errorTitle.js';

const errors = (): string[] => useUiStore.getState().errors.map(toastText);

const PLAYWRIGHT: McpServerConfig = {
  name: 'playwright',
  command: 'npx',
  args: ['@playwright/mcp', '--headless'],
  env: {},
  enabled: true,
  voice: false,
  voiceOff: [],
};
const DEVTOOLS: McpServerConfig = {
  name: 'chrome-devtools',
  command: 'npx',
  args: ['chrome-devtools-mcp'],
  env: { DEBUG: '1' },
  enabled: false,
  voice: false,
  voiceOff: [],
};

function reportServers(servers: McpServerConfig[] | undefined): void {
  reportHost('d1', {
    hostName: 'mac',
    ...(servers === undefined ? {} : { harnessMcpServers: servers }),
  });
}

async function openPage(): Promise<void> {
  renderSettings('/settings/mcp');
  await waitFor(() => expect(screen.getByTestId('settings-mcp')).toBeInTheDocument());
}

const fill = (testid: string, value: string): void => {
  fireEvent.change(screen.getByTestId(testid), { target: { value } });
};

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
  vi.stubGlobal('fetch', makeFetch());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

describe('Settings → MCP', () => {
  it('lists Patch, always on, then the host’s servers in its order', async () => {
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    const list = screen.getByTestId('mcp-servers');
    const rows = Array.from(list.querySelectorAll('[data-testid^="mcp-server-"]'))
      .map((el) => el.getAttribute('data-testid'))
      .filter((id) => !/-(enabled|voice|summary)$/.test(id!));
    expect(rows).toEqual(['mcp-server-playwright', 'mcp-server-chrome-devtools']);
    expect(screen.getByTestId('mcp-server-patch')).toHaveTextContent('Always on');
    // Wording keeps three things apart: the host (host), its MCP servers,
    // and Patch's built-in tools server — never just "Patch" or "servers".
    expect(screen.getByTestId('mcp-server-patch')).toHaveTextContent('Patch tools');
    expect(screen.getByTestId('mcp-server-patch')).toHaveTextContent('Built-in MCP server');
    expect(list).toHaveTextContent('MCP servers on mac');
    expect(screen.getByTestId('mcp-add')).toHaveTextContent('Add MCP server');
    // Patch's own server has no switch and no editor.
    expect(screen.queryByTestId('mcp-server-patch-enabled')).toBeNull();
    expect(screen.getByTestId('mcp-server-playwright')).toHaveTextContent(
      'npx @playwright/mcp --headless',
    );
    expect((screen.getByTestId('mcp-server-playwright-enabled') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(
      (screen.getByTestId('mcp-server-chrome-devtools-enabled') as HTMLInputElement).checked,
    ).toBe(false);
  });

  it('a host that reports patchMcpEnabled gets a switch that sends only that flag', async () => {
    const { sent } = fakeWs();
    reportHost('d1', { hostName: 'mac', harnessMcpServers: [PLAYWRIGHT], patchMcpEnabled: true });
    await openPage();
    expect(screen.getByTestId('mcp-server-patch')).not.toHaveTextContent('Always on');
    expect((screen.getByTestId('mcp-server-patch-enabled') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('mcp-server-patch-enabled'));
    expect(sent).toEqual([{ type: 'host.settings', hostId: 'd1', patchMcpEnabled: false }]);
    act(() =>
      reportHost('d1', {
        hostName: 'mac',
        harnessMcpServers: [PLAYWRIGHT],
        patchMcpEnabled: false,
      }),
    );
    await waitFor(() =>
      expect((screen.getByTestId('mcp-server-patch-enabled') as HTMLInputElement).checked).toBe(
        false,
      ),
    );
  });

  it('a host without the setting is told to update, with nothing to edit', async () => {
    reportServers(undefined);
    await openPage();
    expect(screen.getByTestId('mcp-unsupported')).toHaveTextContent(
      'Update mac to manage its MCP servers',
    );
    expect(screen.queryByTestId('mcp-add')).toBeNull();
    expect(screen.queryByTestId('mcp-servers')).toBeNull();
  });

  it('a host that has not reported says so, with nothing to edit', async () => {
    await openPage();
    expect(screen.getByTestId('settings-host-unreported')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-add')).toBeNull();
  });

  it('toggling a server sends the whole list with just that one flipped', async () => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-chrome-devtools-enabled'));
    expect(sent).toEqual([
      {
        type: 'host.settings',
        hostId: 'd1',
        harnessMcpServers: [PLAYWRIGHT, { ...DEVTOOLS, enabled: true }],
      },
    ]);
    // Not patched locally: the switch shows what the host holds until it says otherwise.
    expect(
      (screen.getByTestId('mcp-server-chrome-devtools-enabled') as HTMLInputElement).checked,
    ).toBe(false);
    act(() => reportServers([PLAYWRIGHT, { ...DEVTOOLS, enabled: true }]));
    await waitFor(() =>
      expect(
        (screen.getByTestId('mcp-server-chrome-devtools-enabled') as HTMLInputElement).checked,
      ).toBe(true),
    );
  });

  it('adds a server, splitting the command line and parsing the environment', async () => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    expect(screen.getByTestId('mcp-add')).toBeDisabled();
    // A new server has nothing to remove.
    expect(screen.queryByTestId('mcp-editor-remove')).toBeNull();
    fill('mcp-editor-name', ' todoist ');
    fill('mcp-editor-command', 'node "/opt/my tools/todoist.js" --port 3');
    fill('mcp-editor-env', 'TOKEN=abc=def\n\n  REGION = eu');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(sent).toEqual([
      {
        type: 'host.settings',
        hostId: 'd1',
        harnessMcpServers: [
          PLAYWRIGHT,
          {
            name: 'todoist',
            command: 'node',
            args: ['/opt/my tools/todoist.js', '--port', '3'],
            env: { TOKEN: 'abc=def', REGION: ' eu' },
            enabled: true,
            voice: true,
            voiceOff: [],
          },
        ],
      },
    ]);
    // Sent, so the editor closes; the new row appears on the host's report.
    expect(screen.queryByTestId('mcp-editor')).toBeNull();
    expect(screen.getByTestId('mcp-add')).not.toBeDisabled();
  });

  it('Cancel on a new server closes it and sends nothing', async () => {
    const { sent } = fakeWs();
    reportServers([]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', 'x');
    fireEvent.click(screen.getByTestId('mcp-editor-cancel'));
    expect(screen.queryByTestId('mcp-editor')).toBeNull();
    expect(sent).toEqual([]);
  });

  it.each([
    ['an invalid name', 'has space', 'Name may only use letters, digits, - and _ (at most 64)'],
    ['a duplicate name', 'playwright', 'MCP server names must be unique'],
    ['the reserved name', 'patch', '"patch" is reserved for Patch\'s own tools'],
  ])('refuses %s with the wire’s own words, and sends nothing', async (_what, name, message) => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', name);
    fill('mcp-editor-command', 'npx thing');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(screen.getByTestId('mcp-editor-error')).toHaveTextContent(message);
    expect(sent).toEqual([]);
    // The editor stays open with what was typed.
    expect(screen.getByTestId('mcp-editor-name')).toHaveValue(name);
  });

  it('refuses a server with no command, and a malformed environment line', async () => {
    const { sent } = fakeWs();
    reportServers([]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', 'thing');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(screen.getByTestId('mcp-editor-error')).toHaveTextContent('Command is required');
    fill('mcp-editor-command', 'npx thing');
    fill('mcp-editor-env', 'JUSTAKEY');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(screen.getByTestId('mcp-editor-error')).toHaveTextContent(
      'Environment line "JUSTAKEY" is not KEY=VALUE',
    );
    expect(sent).toEqual([]);
  });

  it('clicking a server opens it for editing, and Save sends the edited list', async () => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    fireEvent.click(
      within(screen.getByTestId('mcp-server-chrome-devtools')).getByRole('button', {
        name: /chrome-devtools/,
      }),
    );
    expect(screen.getByTestId('mcp-editor-name')).toHaveValue('chrome-devtools');
    expect(screen.getByTestId('mcp-editor-command')).toHaveValue('npx chrome-devtools-mcp');
    expect(screen.getByTestId('mcp-editor-env')).toHaveValue('DEBUG=1');
    fill('mcp-editor-command', 'npx chrome-devtools-mcp --isolated');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(sent).toEqual([
      {
        type: 'host.settings',
        hostId: 'd1',
        // Same place in the list, same on/off.
        harnessMcpServers: [
          PLAYWRIGHT,
          { ...DEVTOOLS, args: ['chrome-devtools-mcp', '--isolated'] },
        ],
      },
    ]);
    expect(screen.queryByTestId('mcp-editor')).toBeNull();
  });

  it('renaming one server onto another’s name is refused', async () => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    fireEvent.click(
      within(screen.getByTestId('mcp-server-chrome-devtools')).getByRole('button', {
        name: /chrome-devtools/,
      }),
    );
    fill('mcp-editor-name', 'playwright');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(screen.getByTestId('mcp-editor-error')).toHaveTextContent(
      'MCP server names must be unique',
    );
    expect(sent).toEqual([]);
  });

  it('Remove asks first; cancelling keeps it, confirming sends the list without it', async () => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    fireEvent.click(
      within(screen.getByTestId('mcp-server-playwright')).getByRole('button', {
        name: /playwright/,
      }),
    );
    fireEvent.click(screen.getByTestId('mcp-editor-remove'));
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent(
      'Remove the playwright MCP server from mac?',
    );
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await act(async () => {});
    expect(sent).toEqual([]);
    expect(screen.getByTestId('mcp-editor')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mcp-editor-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() =>
      expect(sent).toEqual([
        { type: 'host.settings', hostId: 'd1', harnessMcpServers: [DEVTOOLS] },
      ]),
    );
    await waitFor(() => expect(screen.queryByTestId('mcp-editor')).toBeNull());
  });

  it('an edit aimed at an offline host is refused, naming it, and the editor stays open', async () => {
    const { sent } = fakeWs();
    reportServers([PLAYWRIGHT]);
    usePresenceStore.getState().setHostOnline('d1', false);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-playwright-enabled'));
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', 'thing');
    fill('mcp-editor-command', 'npx thing');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(sent).toEqual([]);
    expect(screen.getByTestId('mcp-editor')).toBeInTheDocument();
    // The refusal is the toast; the form does not repeat it as its own error.
    expect(screen.queryByTestId('mcp-editor-error')).toBeNull();
    await waitFor(() =>
      expect(errors().filter((e) => /host offline: mac/i.test(e)).length).toBeGreaterThanOrEqual(1),
    );
  });
});

describe('MCP helpers', () => {
  it('splits a command line on spaces, keeping quoted words whole', () => {
    expect(splitCommandLine(`npx -y "@scope/pkg name" 'a b' c`)).toEqual([
      'npx',
      '-y',
      '@scope/pkg name',
      'a b',
      'c',
    ]);
    expect(splitCommandLine('   ')).toEqual([]);
  });

  it('joins it back, quoting any word with a space or nothing in it', () => {
    expect(joinCommandLine(['node', '/opt/my tools/x.js', ''])).toBe(
      'node "/opt/my tools/x.js" ""',
    );
    expect(splitCommandLine(joinCommandLine(['a b', 'c']))).toEqual(['a b', 'c']);
  });

  it('keeps quotes inside a word together, and round-trips arguments that contain quotes', () => {
    expect(splitCommandLine('npx --root="/my dir" -y x')).toEqual([
      'npx',
      '--root=/my dir',
      '-y',
      'x',
    ]);
    const words = ['cmd', 'say "hi there"', 'back\\slash and space', "it's", 'C:\\plain\\path'];
    expect(splitCommandLine(joinCommandLine(words))).toEqual(words);
  });

  it('parses KEY=VALUE lines, and round-trips them', () => {
    expect(parseEnvLines('A=1\nB = two=2\n')).toEqual({ env: { A: '1', B: ' two=2' } });
    expect(parseEnvLines('=nokey')).toEqual({
      error: 'Environment line "=nokey" is not KEY=VALUE',
    });
    expect(envToLines({ A: '1', B: '2' })).toBe('A=1\nB=2');
  });

  it('checks a list against the wire schema', () => {
    expect(mcpListProblem([PLAYWRIGHT, DEVTOOLS])).toBeNull();
    expect(mcpListProblem([{ ...PLAYWRIGHT, name: 'x'.repeat(65) }])).toBe(
      'Name may only use letters, digits, - and _ (at most 64)',
    );
  });
});

describe('Settings → MCP: tools for the voice', () => {
  const HOME: McpServerConfig = {
    name: 'home',
    url: 'http://ha.local:8123/api/mcp',
    tokenSecret: 'HA_TOKEN',
    enabled: true,
    voice: true,
    voiceOff: ['TurnOff'],
  };
  const reportHome = (): void =>
    reportHost('d1', {
      hostName: 'mac',
      harnessMcpServers: [HOME],
      voiceToolGroupsOff: ['timers'],
      agentToolGroupsOff: ['timers'],
      mcpTools: {
        home: {
          tools: [
            { name: 'GetState', description: 'Read an entity' },
            { name: 'TurnOff', description: 'Turn something off' },
            { name: 'Brightness', description: 'Set brightness' },
          ],
        },
      },
    });

  it('says how many tools a server has and how many are turned off, and counts the total', async () => {
    reportHome();
    await openPage();
    expect(screen.getByTestId('mcp-server-home-summary')).toHaveTextContent(
      '3 tools · 1 turned off for the voice',
    );
    expect(screen.getByTestId('mcp-voice-count')).toHaveTextContent(/The voice has \d+ tools/);
    expect(screen.getByTestId('mcp-voice-count')).toHaveTextContent('pick the wrong one');
  });

  it("a server's Voice and Agent switches change only their own flag", async () => {
    const { sent } = fakeWs();
    reportHome();
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-home-voice'));
    fireEvent.click(screen.getByTestId('mcp-server-home-enabled'));
    expect(sent).toEqual([
      { type: 'host.settings', hostId: 'd1', harnessMcpServers: [{ ...HOME, voice: false }] },
      { type: 'host.settings', hostId: 'd1', harnessMcpServers: [{ ...HOME, enabled: false }] },
    ]);
  });

  it('turning a tool off stores only its name; turning it back on removes it', async () => {
    const { sent } = fakeWs();
    reportHome();
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-home').querySelector('button')!);
    expect((screen.getByTestId('mcp-tool-TurnOff-voice') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId('mcp-tool-Brightness-voice') as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId('mcp-tool-GetState-voice'));
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(sent).toEqual([
      {
        type: 'host.settings',
        hostId: 'd1',
        harnessMcpServers: [{ ...HOME, voiceOff: ['TurnOff', 'GetState'] }],
      },
    ]);
  });

  it('adds a remote server by address, with the name of the secret holding its token', async () => {
    const { sent } = fakeWs();
    reportHome();
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', 'todoist');
    fireEvent.change(screen.getByTestId('mcp-editor-transport'), { target: { value: 'url' } });
    fill('mcp-editor-url', 'http://t.local/mcp');
    fill('mcp-editor-token-secret', 'TODOIST_TOKEN');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(sent).toEqual([
      {
        type: 'host.settings',
        hostId: 'd1',
        harnessMcpServers: [
          HOME,
          {
            name: 'todoist',
            url: 'http://t.local/mcp',
            tokenSecret: 'TODOIST_TOKEN',
            enabled: true,
            voice: true,
            voiceOff: [],
          },
        ],
      },
    ]);
  });

  it('a built-in group has a Voice switch that sends the whole off list', async () => {
    const { sent } = fakeWs();
    reportHome();
    await openPage();
    expect((screen.getByTestId('mcp-group-timers-voice') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('mcp-group-chats-voice'));
    expect(sent).toEqual([
      { type: 'host.settings', hostId: 'd1', voiceToolGroupsOff: ['timers', 'chats'] },
    ]);
  });

  it('a built-in group has an Agent switch that sends the whole off list', async () => {
    const { sent } = fakeWs();
    reportHome();
    await openPage();
    expect((screen.getByTestId('mcp-group-timers-agent') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('mcp-group-chats-agent'));
    expect(sent).toEqual([
      { type: 'host.settings', hostId: 'd1', agentToolGroupsOff: ['timers', 'chats'] },
    ]);
    expect(screen.queryByTestId('mcp-group-tasks-voice')).toBeNull();
  });
});

describe('Settings → MCP: Claude config and OAuth sign-in', () => {
  const REMOTE: McpServerConfig = {
    name: 'granola',
    url: 'https://mcp.example.com/mcp',
    enabled: true,
    voice: true,
    voiceOff: [],
  };

  const setSignedIn = (mcpOAuth: { url: string; error?: string }[] | undefined): void => {
    usePreferencesStore.setState({
      shared: { secrets: { mcpOAuth } } as unknown as NonNullable<
        ReturnType<typeof usePreferencesStore.getState>['shared']
      >,
    });
  };

  it('lists the entries in Claude’s config the host could not load, with why', async () => {
    reportHost('d1', {
      hostName: 'mac',
      harnessMcpServers: [PLAYWRIGHT],
      unsupportedMcpEntries: [{ name: 'legacy', reason: 'SSE transport is not supported' }],
    });
    await openPage();
    const group = screen.getByTestId('mcp-claude-skipped');
    expect(group).toHaveTextContent('legacy');
    expect(group).toHaveTextContent('SSE transport is not supported');
  });

  it('shows no such list when nothing was skipped', async () => {
    reportHost('d1', {
      hostName: 'mac',
      harnessMcpServers: [PLAYWRIGHT],
      unsupportedMcpEntries: [],
    });
    await openPage();
    expect(screen.queryByTestId('mcp-claude-skipped')).toBeNull();
  });

  it('offers sign-in for a remote server without a token secret, and opens the browser page', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) =>
        u.includes('/api/mcp-oauth/start') && init?.method === 'POST'
          ? new Response(JSON.stringify({ signInId: 's1', url: 'https://auth.example.com/go' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          : null,
      ),
    );
    reportServers([REMOTE, PLAYWRIGHT]);
    setSignedIn(undefined);
    await openPage();
    expect(
      within(screen.getByTestId('mcp-server-playwright')).queryByTestId('mcp-signin'),
    ).toBeNull();
    fireEvent.click(within(screen.getByTestId('mcp-server-granola')).getByTestId('mcp-signin'));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith('https://auth.example.com/go', '_blank', 'noopener'),
    );
    await waitFor(() => expect(screen.getByTestId('mcp-signin-waiting')).toBeInTheDocument());
  });

  it('shows a server as signed in, and a failed renewal as needing sign-in again', async () => {
    reportServers([REMOTE]);
    setSignedIn([{ url: REMOTE.url, ...({} as object) }]);
    await openPage();
    expect(screen.getByTestId('mcp-signin-state')).toHaveTextContent('Signed in');
    expect(screen.getByTestId('mcp-signout')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-signin')).toBeNull();
    act(() => setSignedIn([{ url: REMOTE.url, error: 'refresh token revoked' }]));
    await waitFor(() =>
      expect(screen.getByTestId('mcp-signin-state')).toHaveTextContent('needs renewing'),
    );
    expect(screen.getByTestId('mcp-signin')).toHaveTextContent('Sign in again');
  });

  it('offers no sign-in for a server that has a token secret', async () => {
    reportServers([{ ...REMOTE, tokenSecret: 'T' }]);
    await openPage();
    expect(screen.queryByTestId('mcp-signin')).toBeNull();
  });
});
