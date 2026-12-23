// Settings → Tools: the MCP servers every host wires into every chat, beside
// Patch's own tools server.
//
// The list is the account's (shared settings): every edit sends the WHOLE list
// to the server, checked against the wire's own `McpServerList` first, so a bad
// name or a duplicate is refused here — with nothing sent. Nothing is patched
// locally: the list settles on the server's answer. Hosts only report what they
// read from each server, and a page about hosts is drawn only when one has a problem.

import { usePresenceStore, usePreferencesStore, requirePreferences } from '@patch/client';
import { spySave } from './helpers/settingsFrame.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import type { McpServerConfig } from '@patch/wire';
import {
  envToLines,
  joinCommandLine,
  mcpListProblem,
  parseEnvLines,
  splitCommandLine,
} from '../routes/settings/mcp/commandLine.js';
import { reportHost } from './presenceHelpers.js';
import { setActiveWs } from '../api/ws.js';
import type { ClaudeMcpEntry, WireEvent } from '@patch/wire';
import type { Connection } from '@patch/client';
import { api } from '../api/rest.js';
import { sharedState } from './sharedHelpers.js';
import { makeFetch, renderSettings, resetSettingsState } from './settingsHarness.js';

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

function shared(
  patch: Partial<ReturnType<typeof usePreferencesStore.getState>['preferences']>,
): void {
  const prefs = requirePreferences();
  usePreferencesStore.setState({ preferences: { ...prefs, ...patch } });
}
const reportServers = (servers: McpServerConfig[]): void => shared({ harnessMcpServers: servers });

async function openPage(): Promise<void> {
  renderSettings('/settings/mcp');
  await waitFor(() => expect(screen.getByTestId('settings-mcp')).toBeInTheDocument());
}

const fill = (testid: string, value: string): void => {
  fireEvent.change(screen.getByTestId(testid), { target: { value } });
};

let patch: ReturnType<typeof spySave>;
beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
  vi.stubGlobal('fetch', makeFetch());
  patch = spySave();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

describe('Settings → Tools', () => {
  it('lists Patch, then the account’s servers in their order, with no host in sight', async () => {
    reportHost('d1', { hostName: 'mac' });
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    const list = screen.getByTestId('mcp-servers');
    const rows = Array.from(list.querySelectorAll('[data-testid^="mcp-server-"]'))
      .map((el) => el.getAttribute('data-testid'))
      .filter((id) => !/-(enabled|voice|summary)$/.test(id!));
    expect(rows).toEqual(['mcp-server-playwright', 'mcp-server-chrome-devtools']);
    expect(screen.getByTestId('mcp-server-patch')).toHaveTextContent('Patch tools');
    expect(screen.getByTestId('mcp-server-patch')).toHaveTextContent('Built-in MCP server');
    expect(list).toHaveTextContent('Patch MCP servers');
    expect(list).not.toHaveTextContent('mac');
    expect(screen.queryByTestId('settings-host-switch')).toBeNull();
    expect(screen.getByTestId('mcp-add')).toHaveTextContent('Add MCP server');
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

  it('Patch’s own server has a switch that sends only that flag, and shows the account’s answer', async () => {
    reportServers([PLAYWRIGHT]);
    await openPage();
    expect((screen.getByTestId('mcp-server-patch-enabled') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('mcp-server-patch-enabled'));
    expect(patch).toHaveBeenCalledWith({ patchMcpEnabled: false });
    act(() => shared({ patchMcpEnabled: false }));
    await waitFor(() =>
      expect((screen.getByTestId('mcp-server-patch-enabled') as HTMLInputElement).checked).toBe(
        false,
      ),
    );
  });

  it('toggling a server sends the whole list with just that one flipped, and settles on the answer', async () => {
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-chrome-devtools-enabled'));
    expect(patch).toHaveBeenCalledWith({
      harnessMcpServers: [PLAYWRIGHT, { ...DEVTOOLS, enabled: true }],
    });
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
    reportServers([PLAYWRIGHT]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    expect(screen.getByTestId('mcp-add')).toBeDisabled();
    expect(screen.queryByTestId('mcp-editor-remove')).toBeNull();
    fill('mcp-editor-name', ' todoist ');
    fill('mcp-editor-command', 'node "/opt/my tools/todoist.js" --port 3');
    fill('mcp-editor-env', 'TOKEN=abc=def\n\n  REGION = eu');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(patch).toHaveBeenCalledWith({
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
    });
    expect(screen.queryByTestId('mcp-editor')).toBeNull();
    expect(screen.getByTestId('mcp-add')).not.toBeDisabled();
  });

  it('Cancel on a new server closes it and sends nothing', async () => {
    reportServers([]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', 'x');
    fireEvent.click(screen.getByTestId('mcp-editor-cancel'));
    expect(screen.queryByTestId('mcp-editor')).toBeNull();
    expect(patch).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid name', 'has space', 'Name may only use letters, digits, - and _ (at most 64)'],
    ['a duplicate name', 'playwright', 'MCP server names must be unique'],
    ['the reserved name', 'patch', '"patch" is reserved for Patch\'s own tools'],
  ])('refuses %s with the wire’s own words, and sends nothing', async (_what, name, message) => {
    reportServers([PLAYWRIGHT]);
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', name);
    fill('mcp-editor-command', 'npx thing');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(screen.getByTestId('mcp-editor-error')).toHaveTextContent(message);
    expect(patch).not.toHaveBeenCalled();
    expect(screen.getByTestId('mcp-editor-name')).toHaveValue(name);
  });

  it('refuses a server with no command, and a malformed environment line', async () => {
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
    expect(patch).not.toHaveBeenCalled();
  });

  it('clicking a server opens it for editing, and Save sends the edited list', async () => {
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
    expect(patch).toHaveBeenCalledWith({
      harnessMcpServers: [PLAYWRIGHT, { ...DEVTOOLS, args: ['chrome-devtools-mcp', '--isolated'] }],
    });
    expect(screen.queryByTestId('mcp-editor')).toBeNull();
  });

  it('renaming one server onto another’s name is refused', async () => {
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
    expect(patch).not.toHaveBeenCalled();
  });

  it('Remove asks first; cancelling keeps it, confirming sends the list without it', async () => {
    reportServers([PLAYWRIGHT, DEVTOOLS]);
    await openPage();
    fireEvent.click(
      within(screen.getByTestId('mcp-server-playwright')).getByRole('button', {
        name: /playwright/,
      }),
    );
    fireEvent.click(screen.getByTestId('mcp-editor-remove'));
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent(
      'Remove the playwright MCP server?',
    );
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await act(async () => {});
    expect(patch).not.toHaveBeenCalled();
    expect(screen.getByTestId('mcp-editor')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mcp-editor-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ harnessMcpServers: [DEVTOOLS] }));
    await waitFor(() => expect(screen.queryByTestId('mcp-editor')).toBeNull());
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

describe('Settings → Tools: tools for the voice', () => {
  const HOME: McpServerConfig = {
    name: 'home',
    url: 'http://ha.local:8123/api/mcp',
    enabled: true,
    voice: true,
    voiceOff: ['TurnOff'],
  };
  const reportHome = (): void => {
    shared({
      harnessMcpServers: [HOME],
      voiceToolGroupsOff: ['timers'],
      agentToolGroupsOff: ['timers'],
    });
    reportHost('d1', {
      hostName: 'mac',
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
  };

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
    reportHome();
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-home-voice'));
    fireEvent.click(screen.getByTestId('mcp-server-home-enabled'));
    expect(patch.mock.calls).toEqual([
      [{ harnessMcpServers: [{ ...HOME, voice: false }] }],
      [{ harnessMcpServers: [{ ...HOME, enabled: false }] }],
    ]);
  });

  it('turning a tool off stores only its name; turning it back on removes it', async () => {
    reportHome();
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-home').querySelector('button')!);
    expect((screen.getByTestId('mcp-tool-TurnOff-voice') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId('mcp-tool-Brightness-voice') as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId('mcp-tool-GetState-voice'));
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(patch).toHaveBeenCalledWith({
      harnessMcpServers: [{ ...HOME, voiceOff: ['TurnOff', 'GetState'] }],
    });
  });

  it('adds a remote server by address; its token is a field of the form, saved with it, write-only', async () => {
    reportHome();
    const saveToken = vi.spyOn(api, 'setMcpToken').mockResolvedValue(
      sharedState({
        settings: { harnessMcpServers: [HOME] },
        secrets: { mcpTokens: ['http://t.local/mcp'] },
      }),
    );
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-add'));
    fill('mcp-editor-name', 'todoist');
    fireEvent.change(screen.getByTestId('mcp-editor-transport'), { target: { value: 'url' } });
    expect(screen.getByTestId('mcp-token-input')).toBeDisabled();
    fill('mcp-editor-url', 'http://t.local/mcp');
    expect(screen.getByTestId('mcp-token-input')).toHaveAttribute('type', 'password');
    fill('mcp-token-input', ' ha-123 ');
    expect(saveToken).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    await waitFor(() => expect(saveToken).toHaveBeenCalledWith('http://t.local/mcp', 'ha-123'));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({
        harnessMcpServers: [
          HOME,
          { name: 'todoist', url: 'http://t.local/mcp', enabled: true, voice: true, voiceOff: [] },
        ],
      }),
    );
  });

  it('saving with the token field empty leaves the held token alone', async () => {
    reportHome();
    usePreferencesStore.setState({
      shared: { secrets: { mcpTokens: [HOME.url] } } as unknown as NonNullable<
        ReturnType<typeof usePreferencesStore.getState>['shared']
      >,
    });
    const saveToken = vi.spyOn(api, 'setMcpToken');
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-home').querySelector('button')!);
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(saveToken).not.toHaveBeenCalled();
  });

  it('removes a saved token', async () => {
    reportHome();
    usePreferencesStore.setState({
      shared: { secrets: { mcpTokens: [HOME.url] } } as unknown as NonNullable<
        ReturnType<typeof usePreferencesStore.getState>['shared']
      >,
    });
    const clear = vi.spyOn(api, 'clearMcpToken').mockResolvedValue(sharedState());
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-server-home').querySelector('button')!);
    expect(screen.getByTestId('mcp-token-status')).toHaveTextContent('Token set');
    fireEvent.click(screen.getByTestId('mcp-token-remove'));
    await waitFor(() => expect(clear).toHaveBeenCalledWith(HOME.url));
  });

  it('a built-in group has a Voice switch that sends the whole off list', async () => {
    reportHome();
    await openPage();
    expect((screen.getByTestId('mcp-group-timers-voice') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('mcp-group-chats-voice'));
    expect(patch).toHaveBeenCalledWith({ voiceToolGroupsOff: ['timers', 'chats'] });
  });

  it('a built-in group has an Agent switch that sends the whole off list', async () => {
    reportHome();
    await openPage();
    expect((screen.getByTestId('mcp-group-timers-agent') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('mcp-group-chats-agent'));
    expect(patch).toHaveBeenCalledWith({ agentToolGroupsOff: ['timers', 'chats'] });
    expect(screen.queryByTestId('mcp-group-tasks-voice')).toBeNull();
  });
});

describe('Settings → Tools: a host with a problem', () => {
  it("says on the server's row why a host could not read it, naming the host when another could", async () => {
    reportServers([{ ...PLAYWRIGHT, voice: true }]);
    reportHost('d1', {
      hostName: 'mac',
      mcpTools: { playwright: { tools: [{ name: 'click', description: 'Click' }] } },
    });
    reportHost('d2', {
      hostName: 'hetzner',
      mcpTools: { playwright: { error: "Can't start: npx isn't installed" } },
    });
    await openPage();
    expect(screen.getByTestId('mcp-server-playwright-problem')).toHaveTextContent(
      "Can't start: npx isn't installed (on hetzner)",
    );
    fireEvent.click(
      within(screen.getByTestId('mcp-server-playwright')).getByRole('button', {
        name: /playwright/,
      }),
    );
    expect(screen.getByTestId('mcp-editor-read-problem')).toHaveTextContent('(on hetzner)');
    expect(screen.getByTestId('mcp-editor-remove')).toBeInTheDocument();
  });

  it('says the problem plainly when no host could read it', async () => {
    reportServers([{ ...PLAYWRIGHT, voice: true }]);
    reportHost('d1', {
      hostName: 'mac',
      mcpTools: { playwright: { error: 'Refused its token. Open it and paste a new one' } },
    });
    await openPage();
    expect(screen.getByTestId('mcp-server-playwright-problem')).toHaveTextContent(
      /^Refused its token. Open it and paste a new one$/,
    );
  });

  it('shows no problem while every host runs everything', async () => {
    reportServers([PLAYWRIGHT]);
    reportHost('d1', {
      hostName: 'mac',
      mcpTools: { playwright: { tools: [{ name: 'click', description: 'Click' }] } },
    });
    await openPage();
    expect(screen.queryByTestId('mcp-server-playwright-problem')).toBeNull();
  });
});

describe('Settings → Tools: Claude config and OAuth sign-in', () => {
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

  it('offers sign-in for a remote server only once a host was refused and nothing is held', async () => {
    reportServers([REMOTE]);
    setSignedIn(undefined);
    reportHost('d1', { hostName: 'mac', mcpTools: { granola: { tools: [] } } });
    await openPage();
    expect(screen.queryByTestId('mcp-signin')).toBeNull();
    reportHost('d1', { hostName: 'mac', mcpTools: { granola: { needsAuth: true } } });
    expect(await screen.findByTestId('mcp-signin')).toBeInTheDocument();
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
    reportHost('d1', { hostName: 'mac', mcpTools: { granola: { needsAuth: true } } });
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

  it('offers no sign-in for a server that has a token', async () => {
    reportServers([REMOTE]);
    usePreferencesStore.setState({
      shared: { secrets: { mcpTokens: [REMOTE.url] } } as unknown as NonNullable<
        ReturnType<typeof usePreferencesStore.getState>['shared']
      >,
    });
    await openPage();
    expect(screen.queryByTestId('mcp-signin')).toBeNull();
  });
});

describe('Settings → Tools: Claude Code servers', () => {
  const NOTES: ClaudeMcpEntry = {
    name: 'notes',
    origin: { file: 'project', folder: '/work/app' },
    server: { command: 'npx', args: ['notes-mcp'], env: {} },
    on: true,
  };
  const BRIDGED: ClaudeMcpEntry = {
    name: 'wiki',
    origin: { file: 'claude' },
    server: { command: 'npx', args: ['-y', 'mcp-remote', 'https://wiki.example.com/mcp'], env: {} },
    remoteUrl: 'https://wiki.example.com/mcp',
    on: true,
  };
  const LEGACY: ClaudeMcpEntry = {
    name: 'legacy',
    origin: { file: 'settings' },
    server: { url: 'https://old.example.com/sse' },
    remoteUrl: 'https://old.example.com/sse',
    on: true,
    problem: 'SSE transport is not supported (use Streamable HTTP)',
  };
  const sent = (): WireEvent[] => {
    const out: WireEvent[] = [];
    const push = (e: WireEvent): number => out.push(e);
    setActiveWs({ send: push, safeSend: push } as unknown as Connection);
    return out;
  };

  it('is a group per host that has any, named for the host, with state, scope and address on each row', async () => {
    reportHost('d1', {
      hostName: 'mac',
      claudeMcp: [NOTES, LEGACY],
      mcpTools: { notes: { tools: [{ name: 'a', description: '' }] } },
    });
    reportHost('d2', { hostName: 'laptop', claudeMcp: [] });
    await openPage();
    const group = screen.getByTestId('mcp-claude-d1');
    expect(group).toHaveTextContent('Claude Code · mac');
    expect(screen.queryByTestId('mcp-claude-d2')).toBeNull();
    const row = screen.getByTestId('mcp-claude-d1-notes');
    expect(row).toHaveTextContent('1 tool');
    expect(row).toHaveTextContent('Project app');
    expect(row).toHaveTextContent('npx notes-mcp');
    expect(row).toHaveTextContent('–');
    expect(screen.getByTestId('mcp-claude-d1-legacy')).toHaveTextContent('SSE transport');
    expect(screen.getByTestId('mcp-claude-d1-legacy')).toHaveTextContent('User');
    expect((screen.getByTestId('mcp-claude-d1-legacy-enabled') as HTMLInputElement).disabled).toBe(
      true,
    );
  });

  it('switches a server on that host, by name, without touching Claude’s files', async () => {
    const frames = sent();
    reportHost('d1', { hostName: 'mac', claudeMcp: [NOTES] });
    await openPage();
    fireEvent.click(screen.getByTestId('mcp-claude-d1-notes-enabled'));
    expect(frames).toEqual([
      { type: 'host.settings', hostId: 'd1', claudeMcpSet: { name: 'notes', on: false } },
    ]);
  });

  it('a remote server waiting for sign-in shows it, with its switch off and not switchable', async () => {
    reportHost('d1', {
      hostName: 'mac',
      claudeMcp: [BRIDGED],
      mcpTools: { wiki: { needsAuth: true } },
    });
    await openPage();
    const row = screen.getByTestId('mcp-claude-d1-wiki');
    expect(row).toHaveTextContent('Needs sign-in');
    expect(within(row).getByTestId('mcp-signin')).toBeInTheDocument();
    const toggle = screen.getByTestId('mcp-claude-d1-wiki-enabled') as HTMLInputElement;
    expect([toggle.checked, toggle.disabled]).toEqual([false, true]);
  });

  it('signing in lifts it: the switch is on and can be turned off', async () => {
    reportHost('d1', {
      hostName: 'mac',
      claudeMcp: [BRIDGED],
      mcpTools: { wiki: { needsAuth: true } },
    });
    usePreferencesStore.setState({
      shared: { secrets: { mcpOAuth: [{ url: BRIDGED.remoteUrl }] } } as unknown as NonNullable<
        ReturnType<typeof usePreferencesStore.getState>['shared']
      >,
    });
    await openPage();
    const toggle = screen.getByTestId('mcp-claude-d1-wiki-enabled') as HTMLInputElement;
    expect([toggle.checked, toggle.disabled]).toEqual([true, false]);
  });

  it('saves an edit to that host in the scope the server came from, and removes after asking', async () => {
    const frames = sent();
    reportHost('d1', { hostName: 'mac', claudeMcp: [NOTES] });
    await openPage();
    fireEvent.click(within(screen.getByTestId('mcp-claude-d1-notes')).getByText('notes'));
    expect((screen.getByTestId('mcp-editor-name') as HTMLInputElement).disabled).toBe(true);
    fill('mcp-editor-command', 'node notes.js');
    fireEvent.click(screen.getByTestId('mcp-editor-save'));
    expect(frames).toEqual([
      {
        type: 'host.claude_mcp_save',
        hostId: 'd1',
        name: 'notes',
        origin: { file: 'project', folder: '/work/app' },
        server: { command: 'node', args: ['notes.js'], env: {} },
      },
    ]);
    fireEvent.click(within(screen.getByTestId('mcp-claude-d1-notes')).getByText('notes'));
    fireEvent.click(screen.getByTestId('mcp-editor-remove'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(frames).toHaveLength(2));
    expect(frames[1]).toEqual({
      type: 'host.claude_mcp_remove',
      hostId: 'd1',
      name: 'notes',
      origin: { file: 'project', folder: '/work/app' },
    });
  });
});
