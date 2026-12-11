// Settings → Hosts on mobile (design/settings-redesign; spec/15 § Settings tab,
// spec/02 § Host identity).
//
// Hosts is a page: Add a host in its header, then one accordion row per host.
// Opening a row shows that host's problems with their fixes, its name, version,
// optional components, Files and Terminal, and Remove this host. Every edit is
// addressed to that one host and refused up front, naming it, when it cannot
// hear it.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { useSettingsStore } from '../src/stores/settingsStore';
import {
  renderRN,
  byTestId,
  byLabel,
  findHost,
  queryHost,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { HostsPage, HostsSection } from '../src/components/settings/HostsSection';
import { hostSubtitle, platformLabel, sinceLabel } from '../src/lib/hostLabels';
import { usePresenceStore, type HostPresence } from '../src/stores/presenceStore';
import { api, ApiError } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';

const wsMock = {
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
  reportFocus: vi.fn(),
  restoreFromCache: vi.fn(),
};
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));
const SHARED = {
  version: 2,
  settings: {} as never,
  secrets: { claude: [], codex: [], providerKeys: [] },
  hosts: [],
};
vi.mock('../src/api/rest', () => {
  class ApiError extends Error {
    override readonly name = 'ApiError';
    constructor(
      readonly status: number,
      message: string,
      readonly body: unknown,
    ) {
      super(message);
    }
  }
  return {
    ApiError,
    api: {
      hostManifest: vi.fn(),
      hostInstallCommand: vi.fn(),
      hostPairStart: vi.fn(),
      removeHost: vi.fn(),
      managerHome: vi.fn(),
      addAccount: vi.fn(async () => SHARED),
    },
  };
});

const HOUR = 3600 * 1000;

function pressAlertButton(text: string): Promise<void> {
  const button = __getLastAlert()?.buttons?.find((b) => b.text === text);
  if (!button) throw new Error(`no "${text}" button on the last alert`);
  return actAsync(() => button.onPress?.());
}

function unreported(hostId: string): HostPresence {
  return { hostId, online: false, lastSeenAt: null, host: null, accounts: {} };
}

// Every tree is unmounted after its test: a host page left mounted would see
// the next test's store reset as its host vanishing (and navigate).
const mounted: ReactTestRenderer[] = [];
function render(element: React.ReactElement): ReactTestRenderer {
  const r = renderRN(element);
  mounted.push(r);
  return r;
}
afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  __clearLastAlert();
  __resetRouterMock();
  __setLocalSearchParams({});
  resetHosts();
  setSharedClaude([]);
});

/** The shared accounts the server sent (spec/10: accounts have no host tie). */
function setSharedClaude(
  claude: { id: string; label: string; connected: boolean; email?: string }[],
) {
  useSettingsStore.setState({
    data: {
      preferences: { experimentalFiles: false, experimentalTerminal: false },
      shared: {
        version: 1,
        settings: {},
        secrets: { claude, codex: [], providerKeys: [] },
        hosts: [],
      },
    } as never,
  });
}

/** The Hosts list with `hostId` already open, as a link to a host opens it. */
function openHost(hostId: string): React.ReactElement {
  __setLocalSearchParams({ hostId });
  return <HostsSection />;
}

// ── the list ────────────────────────────────────────────────────────────────

describe('mobile Settings → Hosts → the list', () => {
  it('lists EVERY registered host, not just the default one, by name', () => {
    reportHost('host-b', { hostName: 'beta-box' });
    reportHost('host-a', { hostName: 'alpha' });
    const r = render(<HostsSection />);
    expect(textOf(findHost(r.root, byTestId('host-host-a-name')))).toBe('alpha');
    expect(textOf(findHost(r.root, byTestId('host-host-b-name')))).toBe('beta-box');
    // Sorted by name, not by insertion.
    const rows = r.root
      .findAll((i) => typeof i.type === 'string' && /^host-host-[ab]$/.test(i.props.testID ?? ''))
      .map((i) => i.props.testID);
    expect(rows).toEqual(['host-host-a', 'host-host-b']);
  });

  it('says a host is awaiting its first report rather than naming it falsely', () => {
    usePresenceStore.setState({ hosts: { quiet: unreported('quiet') } });
    const r = render(<HostsSection />);
    expect(textOf(findHost(r.root, byTestId('host-quiet-name')))).toBe('quiet');
    expect(textOf(findHost(r.root, byTestId('host-quiet-status')))).toBe('awaiting first report');
  });

  it('subtitles a row with platform, and online or since when it has been offline', () => {
    reportHost('mac', { hostName: 'mac', platform: 'darwin' });
    reportHost('box', { hostName: 'box', platform: 'linux', runsManager: true }, false);
    usePresenceStore.setState((s) => ({
      hosts: { ...s.hosts, box: { ...s.hosts.box!, lastSeenAt: Date.now() - 3 * HOUR } },
    }));
    const r = render(<HostsSection />);
    expect(textOf(findHost(r.root, byTestId('host-mac-status')))).toBe('macOS · online');
    expect(textOf(findHost(r.root, byTestId('host-box-status')))).toBe(
      `Linux · offline since ${sinceLabel(Date.now() - 3 * HOUR)}`,
    );
  });

  it('leaves battery out of the subtitle, even when an older host reports it', () => {
    reportHost('mac', { platform: 'darwin', power: { onBattery: true, percent: 12 } });
    const r = render(<HostsSection />);
    expect(textOf(findHost(r.root, byTestId('host-mac-status')))).toBe('macOS · online');
  });

  it('hostSubtitle / platformLabel read the reported platform plainly', () => {
    expect(platformLabel('darwin')).toBe('macOS');
    expect(platformLabel('linux')).toBe('Linux');
    expect(platformLabel('win32')).toBe('Windows');
    expect(platformLabel('freebsd')).toBe('freebsd');
    reportHost('w', { platform: 'win32' }, false);
    const w = usePresenceStore.getState().hosts.w!;
    expect(hostSubtitle({ ...w, lastSeenAt: null }, 0)).toBe('Windows · offline');
    expect(hostSubtitle(unreported('q'))).toBe('awaiting first report');
  });

  it('states plainly when no host is registered', () => {
    const r = render(<HostsSection />);
    expect(textOf(findHost(r.root, byTestId('hosts-empty')))).toBe('No hosts yet');
  });
});

// ── Add a host ──────────────────────────────────────────────────────────────

describe('mobile Settings → Hosts → Add a host', () => {
  beforeEach(() => {
    vi.mocked(api.hostManifest).mockResolvedValue({
      version: '0.1.9',
      artifacts: [{ target: 'linux-x64' }, { target: 'darwin-arm64' }],
    });
    vi.mocked(api.hostInstallCommand).mockResolvedValue({
      os: 'macos',
      version: '0.1.9',
      targets: [],
      command: 'curl -fsSL https://x/install.sh | sh',
    });
    vi.mocked(api.hostPairStart).mockResolvedValue({ nonce: 'ABC-123', expiresAt: 1 });
  });

  async function openAddHost(): Promise<ReactTestRenderer> {
    const r = render(<HostsPage />);
    await actAsync(async () => {
      findHost(r.root, byTestId('add-host')).props.onPress();
      await flush();
    });
    await flush();
    return r;
  }

  it('is a page titled Hosts, with the host list under it', () => {
    reportHost('h1', { hostName: 'laptop' });
    const r = render(<HostsPage />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Hosts');
    expect(findHost(r.root, byTestId('host-h1'))).toBeTruthy();
  });

  it('opens on demand with the server’s command, published platforms and a pairing code', async () => {
    const r0 = render(<HostsPage />);
    expect(api.hostManifest).not.toHaveBeenCalled();
    expect(queryHost(r0.root, byTestId('add-host-panel'))).toBeNull();
    r0.unmount();

    const r = await openAddHost();
    // The header button gives way to the panel's own Close.
    expect(queryHost(r.root, byTestId('add-host'))).toBeNull();
    expect(api.hostInstallCommand).toHaveBeenCalledWith('macos');
    expect(textOf(findHost(r.root, byTestId('add-host-command')))).toBe(
      'curl -fsSL https://x/install.sh | sh',
    );
    expect(textOf(findHost(r.root, byTestId('add-host-platforms')))).toBe('Builds: macOS, Linux');
    expect(textOf(findHost(r.root, byTestId('pairing-code')))).toBe('ABC-123');
    await actAsync(() => findHost(r.root, byTestId('add-host-close')).props.onPress());
    expect(queryHost(r.root, byTestId('add-host-panel'))).toBeNull();
    expect(findHost(r.root, byTestId('add-host'))).toBeTruthy();
  });

  it('offers only the operating systems actually published', async () => {
    vi.mocked(api.hostManifest).mockResolvedValue({
      version: '0.1.9',
      artifacts: [{ target: 'linux-arm64' }],
    });
    const r = await openAddHost();
    expect(api.hostInstallCommand).toHaveBeenCalledWith('linux');
    expect(textOf(findHost(r.root, byTestId('add-host-platforms')))).toBe('Builds: Linux');
  });

  it('nothing published: says so and mints no code', async () => {
    vi.mocked(api.hostManifest).mockResolvedValue({ version: '0', artifacts: [] });
    const r = await openAddHost();
    expect(findHost(r.root, byTestId('add-host-error'))).toBeTruthy();
    expect(api.hostPairStart).not.toHaveBeenCalled();
    expect(queryHost(r.root, byTestId('pairing-code'))).toBeNull();
  });

  it('a manifest that cannot be fetched is treated as nothing published', async () => {
    vi.mocked(api.hostManifest).mockRejectedValue(new Error('HTTP 503'));
    const r = await openAddHost();
    expect(findHost(r.root, byTestId('add-host-error'))).toBeTruthy();
    expect(api.hostPairStart).not.toHaveBeenCalled();
  });

  it('a refused command and a failed code are each said in words, with Retry for the code', async () => {
    vi.mocked(api.hostInstallCommand).mockRejectedValue(new Error('no_public_url: nope'));
    vi.mocked(api.hostPairStart).mockRejectedValueOnce(new Error('HTTP 500'));
    const r = await openAddHost();
    expect(textOf(findHost(r.root, byTestId('add-host-command-error')))).toMatch(
      /no public address configured/,
    );
    expect(textOf(findHost(r.root, byTestId('pairing-code-error')))).toBe(
      'Couldn’t issue a pairing code: HTTP 500',
    );
    await actAsync(async () => {
      findHost(r.root, byLabel('Retry')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('pairing-code')))).toBe('ABC-123');
  });

  it('each install-command refusal code is said in words', async () => {
    for (const [code, words] of [
      ['nothing_published', 'No host build has been published yet.'],
      ['no_build_for_os: macos', 'No host build has been published for that operating system yet.'],
      ['something else', 'something else'],
    ] as const) {
      vi.mocked(api.hostInstallCommand).mockRejectedValueOnce(new Error(code));
      const r = await openAddHost();
      expect(textOf(findHost(r.root, byTestId('add-host-command-error')))).toBe(words);
      r.unmount();
    }
  });
});

// ── one host's page ─────────────────────────────────────────────────────────

describe('mobile Settings → Hosts → a host’s page', () => {
  it('a host that has not reported shows only that, and can still be removed', () => {
    usePresenceStore.setState({ hosts: { quiet: unreported('quiet') } });
    const r = render(openHost('quiet'));
    expect(textOf(findHost(r.root, byTestId('host-quiet-status')))).toBe('awaiting first report');
    expect(queryHost(r.root, byTestId('host-quiet-name-input'))).toBeNull();
    expect(queryHost(r.root, byTestId('host-quiet-files'))).toBeNull();
    expect(findHost(r.root, byTestId('host-quiet-remove'))).toBeTruthy();
  });

  it('shows the version with the machine it runs on', () => {
    reportHost('h1', {
      hostName: 'laptop',
      platform: 'darwin',
      arch: 'arm64',
      hostVersion: '1.1.3110',
    });
    const r = render(openHost('h1'));
    expect(textOf(findHost(r.root, byTestId('host-h1-version')))).toContain(
      '1.1.3110 · Apple Silicon',
    );
  });

  it('opens and closes a row on tap, any number at once', () => {
    reportHost('a', { hostName: 'alpha' });
    reportHost('b', { hostName: 'beta' });
    const r = render(<HostsSection />);
    expect(queryHost(r.root, byTestId('host-a-version'))).toBeNull();
    act(() => findHost(r.root, byTestId('host-a')).props.onPress());
    act(() => findHost(r.root, byTestId('host-b')).props.onPress());
    expect(findHost(r.root, byTestId('host-a-version'))).toBeTruthy();
    expect(findHost(r.root, byTestId('host-b-version'))).toBeTruthy();
    act(() => findHost(r.root, byTestId('host-a')).props.onPress());
    expect(queryHost(r.root, byTestId('host-a-version'))).toBeNull();
  });

  describe('Problems', () => {
    it('a backend that failed to install says so, and Try again reinstalls it', async () => {
      reportHost('h1', {
        hostName: 'laptop',
        backends: [
          {
            id: 'claude-code',
            label: 'Claude Code',
            state: 'failed',
            error: 'No network connection',
          },
        ] as never,
      });
      const r = render(openHost('h1'));
      expect(textOf(findHost(r.root, byTestId('host-h1-issue-backend:claude-code')))).toContain(
        'No network connection',
      );
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-issue-backend:claude-code-fix')).props.onPress(),
      );
      expect(wsMock.send).toHaveBeenCalledWith({
        type: 'host.backend_install',
        hostId: 'h1',
        backendId: 'claude-code',
        reinstall: true,
      });
    });

    it('a stuck update says why, and Try again sends host.update', async () => {
      reportHost('h1', {
        hostName: 'laptop',
        hostVersion: '1.0.1',
        updateAvailable: true,
        updateStuck: { reason: 'call', latestVersion: '1.0.9', since: 1 },
      });
      const r = render(openHost('h1'));
      expect(textOf(findHost(r.root, byTestId('host-h1-issue-update')))).toContain(
        'held by a call that has not ended',
      );
      await actAsync(() => findHost(r.root, byTestId('host-h1-issue-update-fix')).props.onPress());
      expect(wsMock.send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'h1' });
    });

    it('a fix on an offline host is disabled, with no alert', () => {
      reportHost(
        'h1',
        {
          hostName: 'laptop',
          updateAvailable: true,
          updateStuck: { reason: 'call', latestVersion: '1.0.9', since: 1 },
        },
        false,
      );
      const r = render(openHost('h1'));
      expect(findHost(r.root, byTestId('host-h1-issue-update-fix')).props.disabled).toBe(true);
      expect(__getLastAlert()).toBeNull();
    });

    it('a healthy host shows none', () => {
      reportHost('h1', { hostName: 'laptop' });
      const r = render(openHost('h1'));
      expect(r.root.findAll((i) => /-issue-/.test(String(i.props.testID ?? '')))).toHaveLength(0);
    });
  });

  describe('Keep awake', () => {
    it('is a switch on macOS that sends host.settings', async () => {
      reportHost('h1', { hostName: 'laptop', platform: 'darwin', keepAwakeOnAc: false });
      const r = render(openHost('h1'));
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-keep-awake')).props.onValueChange(true),
      );
      expect(wsMock.send).toHaveBeenCalledWith({
        type: 'host.settings',
        hostId: 'h1',
        keepAwakeOnAc: true,
      });
    });

    it('is absent off macOS', () => {
      reportHost('h1', { hostName: 'box', platform: 'linux', keepAwakeOnAc: false });
      const r = render(openHost('h1'));
      expect(queryHost(r.root, byTestId('host-h1-keep-awake'))).toBeNull();
    });
  });

  describe('Name', () => {
    it('renames the host; Save appears only once the name changes', async () => {
      reportHost('h1', { hostName: 'laptop' });
      const r = render(openHost('h1'));
      const input = (): ReturnType<typeof findHost> =>
        findHost(r.root, byTestId('host-h1-name-input'));
      expect(input().props.value).toBe('laptop');
      expect(queryHost(r.root, byTestId('host-h1-rename-save'))).toBeNull();
      await actAsync(() => input().props.onChangeText(' studio '));
      await actAsync(() => findHost(r.root, byTestId('host-h1-rename-save')).props.onPress());
      expect(wsMock.send).toHaveBeenCalledWith({
        type: 'host.rename',
        hostId: 'h1',
        hostName: 'studio',
      });
      // The host's next report settles it.
      await actAsync(() => reportHost('h1', { hostName: 'studio' }));
      expect(input().props.value).toBe('studio');
      expect(queryHost(r.root, byTestId('host-h1-rename-save'))).toBeNull();
    });

    it('an empty name is refused, and the field goes back to the real name', async () => {
      reportHost('h1', { hostName: 'laptop' });
      const r = render(openHost('h1'));
      const input = (): ReturnType<typeof findHost> =>
        findHost(r.root, byTestId('host-h1-name-input'));
      await actAsync(() => input().props.onChangeText('  '));
      expect(findHost(r.root, byTestId('host-h1-rename-save')).props.disabled).toBe(true);
      await actAsync(() => input().props.onSubmitEditing());
      expect(__getLastAlert()).toMatchObject({
        title: 'Rename failed',
        message: 'A host name cannot be empty.',
      });
      expect(input().props.value).toBe('laptop');
      expect(wsMock.send).not.toHaveBeenCalled();
    });

    it('submitting the unchanged name sends nothing', async () => {
      reportHost('h1', { hostName: 'laptop' });
      const r = render(openHost('h1'));
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-name-input')).props.onChangeText('laptop '),
      );
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-name-input')).props.onSubmitEditing(),
      );
      expect(wsMock.send).not.toHaveBeenCalled();
      expect(__getLastAlert()).toBeNull();
    });

    it('the name of an offline host cannot be edited, with no alert', () => {
      reportHost('h1', { hostName: 'laptop' }, false);
      const r = render(openHost('h1'));
      expect(findHost(r.root, byTestId('host-h1-name-input')).props.editable).toBe(false);
      expect(__getLastAlert()).toBeNull();
    });
  });

  describe('Components', () => {
    // Components are voice's models: shown only while voice is on.
    beforeEach(() =>
      useSettingsStore.setState((st) => ({
        data: { ...st.data, preferences: { experimentalCalls: true } } as never,
      })),
    );

    const COMPONENTS = [
      { id: 'kokoro', label: 'Kokoro voice', bytes: 340 * 1024 * 1024, state: 'not-installed' },
      { id: 'whisper', label: 'Whisper', bytes: 1024, state: 'installed' },
      { id: 'piper', label: 'Piper', bytes: 10, state: 'downloading', progress: 0.42 },
      { id: 'vad', label: 'VAD', bytes: 10, state: 'failed', error: 'disk full' },
    ] as const;

    it('is absent when the host reports none', () => {
      reportHost('h1', { hostName: 'laptop' });
      const r = render(openHost('h1'));
      expect(queryHost(r.root, byTestId('host-h1-components'))).toBeNull();
    });

    it('states each component and offers the action its state allows', () => {
      reportHost('h1', { hostName: 'laptop', components: [...COMPONENTS] });
      const r = render(openHost('h1'));
      const row = (id: string): string =>
        textOf(findHost(r.root, byTestId(`host-h1-component-${id}`)));
      expect(row('kokoro')).toContain('340.0 MB');
      expect(row('whisper')).toContain('installed');
      expect(row('piper')).toContain('downloading 42%');
      expect(row('vad')).toContain('failed — disk full');
      expect(textOf(findHost(r.root, byTestId('host-h1-component-kokoro-install')))).toBe(
        'Install',
      );
      expect(textOf(findHost(r.root, byTestId('host-h1-component-vad-install')))).toBe('Retry');
      expect(findHost(r.root, byTestId('host-h1-component-whisper-remove'))).toBeTruthy();
      expect(queryHost(r.root, byTestId('host-h1-component-whisper-install'))).toBeNull();
      expect(queryHost(r.root, byTestId('host-h1-component-piper-install'))).toBeNull();
      expect(queryHost(r.root, byTestId('host-h1-component-piper-remove'))).toBeNull();
    });

    it('Install and Retry send host.component_install', async () => {
      reportHost('h1', { hostName: 'laptop', components: [...COMPONENTS] });
      const r = render(openHost('h1'));
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-component-kokoro-install')).props.onPress(),
      );
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-component-vad-install')).props.onPress(),
      );
      expect(wsMock.send.mock.calls.map((c) => c[0])).toEqual([
        { type: 'host.component_install', hostId: 'h1', componentId: 'kokoro' },
        { type: 'host.component_install', hostId: 'h1', componentId: 'vad' },
      ]);
    });

    it('Install on an offline host is refused, naming it', async () => {
      reportHost('h1', { hostName: 'laptop', components: [...COMPONENTS] }, false);
      const r = render(openHost('h1'));
      await actAsync(() =>
        findHost(r.root, byTestId('host-h1-component-kokoro-install')).props.onPress(),
      );
      expect(wsMock.send).not.toHaveBeenCalled();
      expect(__getLastAlert()?.title).toBe('Install failed');
    });

    it('Remove asks first; Cancel sends nothing, Remove sends host.component_remove', async () => {
      reportHost('h1', { hostName: 'laptop', components: [...COMPONENTS] });
      const r = render(openHost('h1'));
      const remove = (): Promise<void> =>
        actAsync(() =>
          findHost(r.root, byTestId('host-h1-component-whisper-remove')).props.onPress(),
        );
      await remove();
      expect(__getLastAlert()).toMatchObject({
        title: 'Remove Whisper?',
        message: 'Delete it from laptop.',
      });
      await pressAlertButton('Cancel');
      expect(wsMock.send).not.toHaveBeenCalled();
      await remove();
      await pressAlertButton('Remove');
      expect(wsMock.send).toHaveBeenCalledWith({
        type: 'host.component_remove',
        hostId: 'h1',
        componentId: 'whisper',
      });
    });
  });

  // spec/15 § Host files and terminal — a host's files and a shell on it,
  // straight from its page, with no chat in between.
  describe('Tools', () => {
    const setExperimental = (on: boolean): void =>
      useSettingsStore.setState((st) => ({
        data: {
          ...st.data,
          preferences: { experimentalFiles: on, experimentalTerminal: on },
        } as never,
      }));

    it('are absent while the Files and Terminal switches are off', () => {
      setExperimental(false);
      reportHost('host-a', { hostName: 'laptop' });
      const r = render(openHost('host-a'));
      expect(r.root.findAll(byTestId('host-host-a-files'))).toHaveLength(0);
      expect(r.root.findAll(byTestId('host-host-a-terminal'))).toHaveLength(0);
    });

    it('opens that host’s Files and Terminal', () => {
      setExperimental(true);
      reportHost('host-a', { hostName: 'laptop' });
      const r = render(openHost('host-a'));
      findHost(r.root, byTestId('host-host-a-files')).props.onPress();
      expect(routerMock.push).toHaveBeenLastCalledWith({
        pathname: '/hosts/[hostId]/files',
        params: { hostId: 'host-a' },
      });
      findHost(r.root, byTestId('host-host-a-terminal')).props.onPress();
      expect(routerMock.push).toHaveBeenLastCalledWith({
        pathname: '/hosts/[hostId]/terminal',
        params: { hostId: 'host-a' },
      });
    });

    it('are unpressable while the host is offline or the link is down', () => {
      setExperimental(true);
      reportHost('host-a', { hostName: 'laptop' }, false);
      const offline = render(openHost('host-a'));
      expect(findHost(offline.root, byTestId('host-host-a-files')).props.onPress).toBeUndefined();
      expect(
        findHost(offline.root, byTestId('host-host-a-terminal')).props.onPress,
      ).toBeUndefined();
      usePresenceStore.getState().setHostOnline('host-a', true);
      usePresenceStore.getState().setConnection('offline');
      const linkDown = render(openHost('host-a'));
      expect(findHost(linkDown.root, byTestId('host-host-a-files')).props.onPress).toBeUndefined();
      expect(
        findHost(linkDown.root, byTestId('host-host-a-terminal')).props.onPress,
      ).toBeUndefined();
    });
  });

  describe('Remove this host', () => {
    beforeEach(() => {
      reportHost('h1', { hostName: 'laptop' });
      reportHost('h2', { hostName: 'other' });
      // h2 is the Manager's home, so removing h1 is plain.
      vi.mocked(api.managerHome).mockResolvedValue({ hostId: 'h2' });
    });

    async function askToRemove(r: ReactTestRenderer): Promise<void> {
      await actAsync(() => findHost(r.root, byTestId('host-h1-remove')).props.onPress());
    }

    it('asks first, naming the host; Cancel does nothing', async () => {
      const r = render(openHost('h1'));
      await askToRemove(r);
      expect(__getLastAlert()).toMatchObject({
        title: 'Remove laptop?',
        message: 'laptop is signed out and has to be paired again to come back.',
      });
      await pressAlertButton('Cancel');
      expect(api.removeHost).not.toHaveBeenCalled();
      expect(usePresenceStore.getState().hosts.h1).toBeDefined();
    });

    it('on confirm removes it from the account, drops it here and goes back', async () => {
      vi.mocked(api.removeHost).mockResolvedValue(undefined as never);
      const r = render(openHost('h1'));
      await askToRemove(r);
      await pressAlertButton('Remove');
      await flush();
      expect(api.removeHost).toHaveBeenCalledWith('h1');
      expect(usePresenceStore.getState().hosts.h1).toBeUndefined();
      // Only that host.
      expect(usePresenceStore.getState().hosts.h2).toBeDefined();
      expect(__getLastAlert()?.title).not.toBe('Remove failed');
    });

    it('shows Removing… and cannot be pressed twice while the request is out', async () => {
      let resolve!: () => void;
      vi.mocked(api.removeHost).mockReturnValue(
        new Promise<void>((r) => {
          resolve = r;
        }) as never,
      );
      const r = render(openHost('h1'));
      await askToRemove(r);
      await pressAlertButton('Remove');
      const button = findHost(r.root, byTestId('host-h1-remove'));
      expect(button.props.disabled).toBe(true);
      expect(textOf(button)).toBe('Removing…');
      await actAsync(async () => {
        resolve();
        await flush();
      });
    });

    it('a 404 says the host is not on the account any more, and keeps it', async () => {
      vi.mocked(api.removeHost).mockRejectedValue(
        new ApiError(404, 'HTTP 404', { error: 'not_found' }),
      );
      const r = render(openHost('h1'));
      await askToRemove(r);
      await pressAlertButton('Remove');
      await flush();
      expect(__getLastAlert()).toMatchObject({
        title: 'Remove failed',
        message: 'laptop is not on this account any more.',
      });
      expect(usePresenceStore.getState().hosts.h1).toBeDefined();
      // Pressable again.
      const button = findHost(r.root, byTestId('host-h1-remove'));
      expect(button.props.disabled).toBe(false);
      expect(textOf(button)).toBe('Remove');
    });

    it('any other failure says the error itself', async () => {
      vi.mocked(api.removeHost).mockRejectedValue(new ApiError(500, 'HTTP 500: boom', null));
      const r = render(openHost('h1'));
      await askToRemove(r);
      await pressAlertButton('Remove');
      await flush();
      expect(__getLastAlert()).toMatchObject({ title: 'Remove failed', message: 'HTTP 500: boom' });
      expect(usePresenceStore.getState().hosts.h1).toBeDefined();
      vi.mocked(api.removeHost).mockRejectedValue(new Error('Network request failed'));
      await askToRemove(r);
      await pressAlertButton('Remove');
      await flush();
      expect(__getLastAlert()?.message).toBe('Network request failed');
    });

    // spec/06 § Changing home: the Manager never moves by itself.
    it('the Manager home is not removed: it asks for a new home first', async () => {
      vi.mocked(api.managerHome).mockResolvedValue({ hostId: 'h1' });
      const r = render(openHost('h1'));
      await askToRemove(r);
      await flush();
      expect(__getLastAlert()).toMatchObject({
        title: "laptop is the Manager's home",
        message: 'Choose a new home for the Manager before removing laptop.',
      });
      await pressAlertButton('Choose new home');
      expect(routerMock.push).toHaveBeenCalledWith({
        pathname: '/settings/[page]',
        params: { page: 'manager' },
      });
      expect(api.removeHost).not.toHaveBeenCalled();
    });

    it('the only host is removed without asking about the Manager', async () => {
      resetHosts();
      reportHost('h1', { hostName: 'laptop' });
      const r = render(openHost('h1'));
      await askToRemove(r);
      expect(__getLastAlert()?.title).toBe('Remove laptop?');
      expect(api.managerHome).not.toHaveBeenCalled();
    });
  });
});
