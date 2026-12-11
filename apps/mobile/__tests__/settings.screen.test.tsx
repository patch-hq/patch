// The Settings tab and its pages (design/settings-redesign): the tab is a
// grouped list — Agents, Setup, System — whose rows each open a page as its own
// screen at /settings/<id>; Updates carries a pip when something is behind; the
// shared `/api/settings` read is loaded on open and refreshed on web's 15s
// interval. /settings/[page] renders the page by id, and says so for an id
// that is not one.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import SettingsScreen from '../app/(tabs)/settings';
import SettingsPageScreen from '../app/settings/[page]';
import LayerEditorScreen from '../app/settings/layer';
import { TEXT_PROMPTS } from '../src/components/settings/AgentBehaviorSection';
import MemoryScreen from '../app/settings/memory';
import McpServerScreen from '../app/settings/mcp-server';
import HostScreen from '../app/hosts/[hostId]/index';
import {
  renderRN,
  findAllHost,
  findHost,
  queryHost,
  byTestId,
  textOf,
  flush,
  actAsync,
  actSync,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { useSettingsStore } from '../src/stores/settingsStore';
import { SETTINGS_PAGES, settingsPage } from '../src/components/settings/pages';
import { reportHost, resetHosts, settingsFixture } from './testUtils/settingsFixtures';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __resetUseUpdates, __setUseUpdates } from './stubs/expo-updates';
import { __setSafeAreaInsets } from './stubs/safe-area-context';
import { __lastCopied, __resetClipboard } from './stubs/expo-clipboard';
import { __getLinkingOpenedUrls, __resetLinkingOpenedUrls } from './stubs/react-native';
import { EXPERIMENTAL_ON } from './testUtils/experimentalOn';

vi.mock('../src/api/rest', () => ({
  api: {
    me: vi.fn(),
    healthz: vi.fn(),
    version: vi.fn(),
    server: vi.fn().mockResolvedValue({ version: '0.1.1', machine: 'Mac mini', dataDir: '/data' }),
    settings: vi.fn(),
    tv: vi.fn().mockResolvedValue({
      bedtimeStart: '22:00',
      bedtimeEnd: '08:00',
      bedtimeEndIsDefault: true,
      pinSet: false,
      lockedReason: null,
      problem: null,
      tvs: [],
    }),
    webBotAuthStatus: vi.fn(),
    setPreferences: vi.fn(),
    models: vi.fn(),
    listSecrets: vi.fn(),
    surfacePairStart: vi.fn(),
    managerHome: vi.fn(() => Promise.resolve({ hostId: null })),
    managerFinished: vi.fn(() => Promise.resolve({ waiting: 0, sending: 0, lastSent: null })),
    getChatSession: vi.fn(() => Promise.resolve({ session: null })),
  },
  ApiError: class ApiError extends Error {},
}));
vi.mock('../src/lib/bootstrap', () => ({ teardown: vi.fn() }));
vi.mock('../src/lib/updateCheck', () => ({
  getLastCheckedAt: vi.fn(() => null),
  runUpdateCheck: vi.fn(),
  fetchPublishedApk: vi.fn(async () => null),
}));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));

let mounted: ReactTestRenderer[] = [];
function render(el: React.ReactElement): ReactTestRenderer {
  const r = renderRN(el);
  mounted.push(r);
  return r;
}

beforeEach(() => {
  __resetClipboard();
  __resetLinkingOpenedUrls();
  __resetRouterMock();
  vi.mocked(api.me)
    .mockReset()
    .mockReturnValue(new Promise(() => {}));
  vi.mocked(api.version)
    .mockReset()
    .mockReturnValue(new Promise(() => {}));
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences).mockReset();
  vi.mocked(api.webBotAuthStatus).mockReset().mockResolvedValue({
    ready: true,
    issue: null,
    origin: 'https://patch.example',
    agentUrl: 'https://patch.example/agent',
    directoryUrl: 'https://patch.example/.well-known/http-message-signatures-directory',
    keyId: 'key-123',
  });
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: [] });
  vi.mocked(api.listSecrets).mockReset().mockResolvedValue({ secrets: [] });
  useSettingsStore.getState()._reset();
  resetHosts();
  reportHost('d1', { hostName: 'laptop', runsManager: true });
});

afterEach(() => {
  for (const r of mounted) r.unmount();
  mounted = [];
  __resetUseUpdates();
});

/** The list's rows, in order, as their titles. */
function rowTitles(r: ReactTestRenderer): string[] {
  return findAllHost(r.root, (i) => /^settings-row-/.test(String(i.props.testID))).map((i) =>
    String(i.props.accessibilityLabel),
  );
}

describe('Settings tab — the list', () => {
  it('shows the title and the design’s groups, rows and order (experimental features off)', async () => {
    vi.mocked(api.settings).mockResolvedValue(
      settingsFixture({ preferences: { ...DEFAULT_SHARED_SETTINGS } }),
    );
    const r = render(<SettingsScreen />);
    await flush();
    const headers = findAllHost(
      r.root,
      (i) => i.type === 'Text' && i.props.accessibilityRole === 'header',
    ).map((i) => textOf(i));
    expect(headers).toEqual(['Settings', 'Setup', 'Agents', 'Voice', 'Advanced', 'App']);
    expect(rowTitles(r)).toEqual([
      'Providers',
      'Server',
      'Hosts',
      'Linked devices',
      'Connected services',
      'Notifications',
      'Agent',
      'Chats',
      'Goals',
      'Memories',
      'Dictation',
      'Meetings',
      'Tools (MCP)',
      'Hooks',
      'Agent identity',
      'Updates',
      'Experimental features',
      'Account',
    ]);
    const inGroup = (g: string): string[] =>
      findAllHost(findHost(r.root, byTestId(`settings-group-${g}`)), (i) =>
        /^settings-row-/.test(String(i.props.testID)),
      ).map((i) => String(i.props.accessibilityLabel));
    expect(inGroup('Setup')).toEqual([
      'Providers',
      'Server',
      'Hosts',
      'Linked devices',
      'Connected services',
      'Notifications',
    ]);
    expect(inGroup('Agents')).toEqual(['Agent', 'Chats', 'Goals', 'Memories']);
    expect(inGroup('Voice')).toEqual(['Dictation', 'Meetings']);
    expect(inGroup('Advanced')).toEqual(['Tools (MCP)', 'Hooks', 'Agent identity']);
    expect(inGroup('App')).toEqual(['Updates', 'Experimental features', 'Account']);
    // Every row says what its page is for.
    expect(textOf(findHost(r.root, byTestId('settings-intro-agent')))).toMatch(/new chat/);
  });

  it('shows the Manager page in the Agents group once experimental features are on', async () => {
    const fixture = settingsFixture();
    vi.mocked(api.settings).mockResolvedValue({
      ...fixture,
      preferences: { ...fixture.preferences, ...EXPERIMENTAL_ON },
    });
    const r = render(<SettingsScreen />);
    await flush();
    expect(rowTitles(r)).toContain('Manager');
    expect(rowTitles(r).indexOf('Manager')).toBe(rowTitles(r).indexOf('Memories') + 1);
    expect(rowTitles(r)).toContain('Voice calls');
    // Experimental pages are marked in the list.
    expect(findHost(r.root, byTestId('settings-exp-manager'))).toBeTruthy();
    expect(findHost(r.root, byTestId('settings-exp-voice'))).toBeTruthy();
  });

  it('draws no page content on the list itself', async () => {
    const r = render(<SettingsScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('manager-watching'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-hosts'))).toBeNull();
  });

  it('says so when the server cannot read its stored accounts and keys', async () => {
    const problem =
      "The stored accounts and keys can't be read: /data/secrets.key is missing. Put back the secrets.key that goes with it, or delete /data/secrets.json and add the accounts and keys again.";
    const fixture = settingsFixture();
    vi.mocked(api.settings).mockResolvedValue({
      ...fixture,
      shared: { ...fixture.shared!, problem },
    });
    const r = render(<SettingsScreen />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('settings-secrets-problem')))).toBe(problem);
  });

  it('shows no problem while the stored accounts and keys read fine', async () => {
    const r = render(<SettingsScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('settings-secrets-problem'))).toBeNull();
  });

  it('tapping a row opens that page as its own screen', async () => {
    const fixture = settingsFixture();
    vi.mocked(api.settings).mockResolvedValue({
      ...fixture,
      preferences: { ...fixture.preferences, ...EXPERIMENTAL_ON },
    });
    const r = render(<SettingsScreen />);
    await flush();
    for (const p of SETTINGS_PAGES) {
      findHost(r.root, byTestId(`settings-row-${p.id}`)).props.onPress();
      expect(routerMock.push).toHaveBeenLastCalledWith({
        pathname: '/settings/[page]',
        params: { page: p.id },
      });
    }
    expect(routerMock.push).toHaveBeenCalledTimes(SETTINGS_PAGES.length);
  });

  it('puts a pip on Updates only when something is behind', async () => {
    const r = render(<SettingsScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('settings-updates-pip'))).toBeNull();
    // A machine with a host update is behind.
    await actAsync(() => reportHost('d1', { hostName: 'laptop', updateAvailable: true }));
    const pip = findHost(r.root, byTestId('settings-updates-pip'));
    // …and it sits on the Updates row, not another.
    const updatesRow = findHost(r.root, byTestId('settings-row-updates'));
    expect(updatesRow.findAll((i) => i === pip)).toHaveLength(1);
  });

  it('an update downloaded and waiting for a restart is behind too', async () => {
    __setUseUpdates({ isUpdatePending: true });
    const r = render(<SettingsScreen />);
    await flush();
    expect(findHost(r.root, byTestId('settings-updates-pip'))).toBeTruthy();
  });

  it('reads /api/settings on open and again every 15s, as web polls it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const r = renderRN(<SettingsScreen />);
      await flush();
      expect(api.settings).toHaveBeenCalledTimes(1);
      await actAsync(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(api.settings).toHaveBeenCalledTimes(2);
      // React 19 only runs an unmount's cleanups inside act.
      actSync(() => r.unmount());
      await actAsync(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(api.settings).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Settings tab — idle', () => {
  it('commits a bounded number of renders while sitting on the list for a minute', async () => {
    // A render loop here pins the JS thread (the 1.1.2194/2195 stalls on /settings):
    // one load a poll may re-render the list, but nothing re-renders it on its own.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let commits = 0;
      const r = renderRN(
        <React.Profiler id="settings" onRender={() => (commits += 1)}>
          <SettingsScreen />
        </React.Profiler>,
      );
      await flush();
      const afterOpen = commits;
      await actAsync(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      // four polls, each at most one commit for the new data
      expect(commits - afterOpen).toBeLessThanOrEqual(8);
      expect(afterOpen).toBeLessThanOrEqual(10);
      r.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('/settings/[page]', () => {
  it('gives the deployment a ready-to-submit Web Bot Auth setup', async () => {
    const committed = settingsFixture().preferences;
    vi.mocked(api.setPreferences).mockResolvedValueOnce({
      preferences: {
        ...committed,
        agentIdentity: { ...committed.agentIdentity, enabled: true },
      },
    });
    __setLocalSearchParams({ page: 'identity' });
    const r = render(<SettingsPageScreen />);
    await flush();
    await flush();
    expect(textOf(findHost(r.root, byTestId('settings-identity-ready')))).toContain('Ready');
    expect(textOf(findHost(r.root, byTestId('settings-identity-key-generation')))).toContain(
      'Ed25519 key',
    );
    expect(textOf(findHost(r.root, byTestId('identity-enabled-status')))).toContain(
      'Off — browser requests are unsigned',
    );
    expect(findHost(r.root, byTestId('identity-enabled')).props.value).toBe(false);
    findHost(r.root, byTestId('identity-enabled')).props.onValueChange(true);
    await flush();
    expect(api.setPreferences).toHaveBeenCalledWith({
      agentIdentity: expect.objectContaining({ enabled: true }),
    });
    const cloudflareValues = textOf(findHost(r.root, byTestId('identity-cloudflare-values')));
    expect(cloudflareValues).toContain('web_bot_auth');
    expect(cloudflareValues).toContain('Signature URL');
    expect(cloudflareValues).not.toContain('Verification method');
    expect(cloudflareValues).not.toContain('Validation instructions');
    expect(cloudflareValues).not.toContain('Use the');
    findHost(r.root, byTestId('identity-copy-directory')).props.onPress();
    await flush();
    expect(__lastCopied()).toBe(
      'https://patch.example/.well-known/http-message-signatures-directory',
    );
    findHost(r.root, byTestId('identity-cloudflare')).props.onPress();
    await flush();
    expect(__getLinkingOpenedUrls()[0]).toContain('dash.cloudflare.com');
  });

  it('hides Web Bot Auth setup on a local-only server', async () => {
    vi.mocked(api.webBotAuthStatus).mockResolvedValueOnce({
      ready: false,
      issue: 'Web Bot Auth requires a publicly accessible HTTPS server',
      origin: 'http://localhost:8787',
      agentUrl: 'http://localhost:8787/agent',
      directoryUrl: 'http://localhost:8787/.well-known/http-message-signatures-directory',
      keyId: 'key-123',
    });
    __setLocalSearchParams({ page: 'identity' });
    const r = render(<SettingsPageScreen />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('settings-identity-unavailable')))).toContain(
      'publicly accessible HTTPS server',
    );
    expect(queryHost(r.root, byTestId('settings-identity-details'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-identity-urls'))).toBeNull();
    expect(queryHost(r.root, byTestId('identity-cloudflare-values'))).toBeNull();
    expect(queryHost(r.root, byTestId('identity-cloudflare'))).toBeNull();
  });

  it('renders each page by id, titled as the list names it, with a back arrow', async () => {
    for (const p of SETTINGS_PAGES) {
      __setLocalSearchParams({ page: p.id });
      const r = render(<SettingsPageScreen />);
      await flush();
      expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe(p.title);
      findHost(r.root, byTestId('settings-back')).props.onPress();
      expect(routerMock.back).toHaveBeenCalled();
      routerMock.back.mockClear();
    }
  });

  it('says so for an id that is not a page, rather than a blank screen', async () => {
    __setLocalSearchParams({ page: 'nope' });
    const r = render(<SettingsPageScreen />);
    await flush();
    expect(findHost(r.root, byTestId('settings-page-unknown'))).toBeTruthy();
    expect(settingsPage('nope')).toBeNull();
    expect(settingsPage('usage')?.id).toBe('providers');
    // The old Prompts address lands on Agent, where the agent's prompts are.
    expect(settingsPage('prompts')?.id).toBe('agent');
  });

  it('a page shows its registry title, one-line intro and, when experimental, the tag', async () => {
    __setLocalSearchParams({ page: 'agent' });
    let r = render(<SettingsPageScreen />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Agent');
    expect(textOf(findHost(r.root, byTestId('settings-intro')))).toMatch(/new chat/);
    expect(queryHost(r.root, byTestId('settings-experimental-tag'))).toBeNull();
    r.unmount();
    __setLocalSearchParams({ page: 'manager' });
    r = render(<SettingsPageScreen />);
    await flush();
    expect(findHost(r.root, byTestId('settings-experimental-tag'))).toBeTruthy();
  });

  // A page is pushed above the tabs, so no tab bar clears the system nav bar
  // for it: its scroll content pads past the bottom inset itself.
  it('pads its scroll content past the system navigation bar', async () => {
    __setSafeAreaInsets({ bottom: 30 });
    __setLocalSearchParams({ page: 'account' });
    const r = render(<SettingsPageScreen />);
    await flush();
    const scroll = findAllHost(r.root, (i) => i.type === 'ScrollView')[0]!;
    expect(scroll.props.contentContainerStyle.paddingBottom).toBe(30 + 24);
    __setSafeAreaInsets({ bottom: 10 });
  });

  it('the host switcher appears on per-host pages once two hosts have reported', async () => {
    // Memories is per host (its entries live on each host).
    __setLocalSearchParams({ page: 'memories' });
    let r = render(<SettingsPageScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('host-switcher'))).toBeNull();
    reportHost('d2', { hostName: 'mac' });
    r = render(<SettingsPageScreen />);
    await flush();
    expect(findHost(r.root, byTestId('host-switcher'))).toBeTruthy();
    // …and never on a page of shared settings (spec/01 § Settings).
    __setLocalSearchParams({ page: 'agent' });
    r = render(<SettingsPageScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('host-switcher'))).toBeNull();
    __setLocalSearchParams({ page: 'manager' });
    r = render(<SettingsPageScreen />);
    await flush();
    expect(queryHost(r.root, byTestId('host-switcher'))).toBeNull();
  });
});

describe('the pages’ own routes', () => {
  it('layer, memory, mcp-server and a host page render their screens from params', async () => {
    reportHost('d1', { hostName: 'laptop', runsManager: true, harnessMcpServers: [] });
    __setLocalSearchParams({ layer: 'system' });
    let r = render(<LayerEditorScreen />);
    expect(findHost(r.root, byTestId('settings-layer-editor'))).toBeTruthy();
    __setLocalSearchParams({ hostId: 'd1', project: 'p', file: 'f.md' });
    r = render(<MemoryScreen />);
    expect(findHost(r.root, byTestId('settings-memory-detail'))).toBeTruthy();
    __setLocalSearchParams({ hostId: 'd1' });
    r = render(<McpServerScreen />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Add server');
    __setLocalSearchParams({ hostId: 'd1' });
    r = render(<HostScreen />);
    expect(findHost(r.root, byTestId('settings-host-detail'))).toBeTruthy();
  });

  it('the layer editor opens for every text prompt', () => {
    for (const layer of Object.keys(TEXT_PROMPTS)) {
      __setLocalSearchParams({ layer });
      const r = render(<LayerEditorScreen />);
      expect(findHost(r.root, byTestId('settings-layer-editor'))).toBeTruthy();
    }
  });

  it('each refuses to open without the params it needs', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      __setLocalSearchParams({ layer: 'bogus' });
      expect(() => renderRN(<LayerEditorScreen />)).toThrow(/unknown layer/);
      __setLocalSearchParams({ hostId: 'd1' });
      expect(() => renderRN(<MemoryScreen />)).toThrow(/without a hostId, project and file/);
      __setLocalSearchParams({});
      expect(() => renderRN(<McpServerScreen />)).toThrow(/without a hostId/);
      expect(() => renderRN(<HostScreen />)).toThrow(/without a hostId/);
    } finally {
      quiet.mockRestore();
    }
  });
});
