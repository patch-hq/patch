import { createElement } from 'react';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BLOCKING_ATTEMPT_THRESHOLD,
  connectionBanner,
  diagnosticsBlocking,
  diagnosticsHeadline,
  type CheckId,
  type ConnectionBannerInput,
  useConnectionBanner,
  useOutageStore,
  usePresenceStore,
  usePreferencesStore,
} from '../src/index.js';
import { harness } from './connection/support.js';

const base: ConnectionBannerInput = {
  conn: 'reconnecting',
  outageVisible: true,
  serverLost: false,
  restarting: null,
  autoUpdate: true,
};
const text = (over: Partial<ConnectionBannerInput>): string | null =>
  connectionBanner({ ...base, ...over });

describe('connectionBanner: the one definition of unreachable', () => {
  it('is quiet while connecting (no flash on load) and while connected', () => {
    expect(text({ conn: 'connecting' })).toBeNull();
    expect(text({ conn: 'connected' })).toBeNull();
    expect(text({ conn: 'unauthenticated' })).toBeNull();
  });

  it('names reconnecting and offline once the outage is visible', () => {
    expect(text({})).toBe('Reconnecting…');
    expect(text({ conn: 'offline' })).toBe('Offline');
  });

  it('waits out the grace', () => {
    expect(text({ outageVisible: false })).toBeNull();
    expect(text({ conn: 'offline', outageVisible: false })).toBeNull();
  });

  it('calls a long outage a lost server', () => {
    expect(text({ serverLost: true })).toBe('Server unreachable. Retrying');
    expect(text({ conn: 'offline', serverLost: true })).toBe('Server unreachable. Retrying');
    expect(text({ conn: 'connected', serverLost: true })).toBeNull();
  });

  it('shows a restart at once, with the version only when hosts update themselves', () => {
    const restarting = { version: '1.2.4' };
    expect(text({ outageVisible: false, restarting })).toBe('Restarting into 1.2.4');
    expect(text({ restarting: { version: null } })).toBe('Restarting');
    expect(text({ restarting, autoUpdate: false })).toBe('Restarting');
    expect(text({ conn: 'connected', restarting })).toBeNull();
  });
});

describe('diagnostics view', () => {
  beforeEach(() => void harness());

  it('names the first failing check after this surface', () => {
    const headlines = (['credential', 'server', 'agent', 'websocket', 'protocol'] as CheckId[]).map(
      diagnosticsHeadline,
    );
    expect(headlines).toEqual([
      "This device isn't paired to your patch account",
      "Can't reach the patch server",
      "Can't reach the agent",
      'The live connection is down',
      'This surface is older than the agent',
    ]);
  });

  it('takes over only for a surface that has never connected and keeps failing', () => {
    const p = {
      connection: 'offline',
      everConnected: false,
      failedAttempts: BLOCKING_ATTEMPT_THRESHOLD,
    } as const;
    expect(diagnosticsBlocking(p, false)).toBe(true);
    expect(diagnosticsBlocking(p, true)).toBe(false);
    expect(diagnosticsBlocking({ ...p, everConnected: true }, false)).toBe(false);
    expect(diagnosticsBlocking({ ...p, connection: 'connected' }, false)).toBe(false);
    expect(
      diagnosticsBlocking({ ...p, failedAttempts: BLOCKING_ATTEMPT_THRESHOLD - 1 }, false),
    ).toBe(false);
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useConnectionBanner', () => {
  const read = (): ReturnType<typeof useConnectionBanner> => {
    let seen: ReturnType<typeof useConnectionBanner> = null;
    const Probe = (): null => {
      seen = useConnectionBanner();
      return null;
    };
    act(() => void create(createElement(Probe)));
    return seen;
  };

  it('reads the link, the outage grace and the update preference together', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    usePresenceStore.setState({ connection: 'offline', restarting: null });
    useOutageStore.setState({ outageVisible: true, serverLost: false });
    expect(read()).toEqual({ label: 'Offline', restarting: false });
    usePresenceStore.setState({ restarting: { version: '2.0.0', at: 1 } });
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, autoUpdateHosts: false },
    });
    expect(read()).toEqual({ label: 'Restarting', restarting: true });
    usePresenceStore.setState({ connection: 'connected', restarting: null });
    expect(read()).toBeNull();
  });
});
