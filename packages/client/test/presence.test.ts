import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCopy, type AuthOkHost, type HostInfoEvent } from '@patch/wire';
import {
  catalogueHostId,
  defaultHostId,
  hostAccount,
  hostAccountChanged,
  hostDefaultModel,
  hostLinkState,
  hostLost,
  hostNameOf,
  hostReturned,
  hostUnauthenticated,
  registerPresenceEvents,
  useHostNames,
  usePresenceStore,
} from '../src/index.js';
import { linkProven, linkSuspect } from '../src/rest/hold.js';
import { harness, authOk } from './connection/support.js';
import { FakeSocket } from '../src/testing/fakeSocket.js';
import { toasts } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const presence = () => usePresenceStore.getState();
const host = (hostId: string, online = false, extra: Partial<AuthOkHost> = {}): AuthOkHost => ({
  hostId,
  online,
  lastSeenAt: null,
  host: null,
  accounts: [],
  ...extra,
});
const report = (hostId: string, extra: Record<string, unknown> = {}): HostInfoEvent =>
  ({
    type: 'host.host',
    hostId,
    hostName: hostId,
    platform: 'darwin',
    arch: 'arm64',
    hostVersion: '0.0.0-test',
    updateAvailable: false,
    autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
    permissionModeDefault: 'bypassPermissions',
    backends: [],
    components: [],
    voiceCatalog: {},
    voiceLocal: { whisper: true, parakeet: true, kokoro: true },
    questionExpiry: true,
    questionExpirySeconds: 60,
    harnessMemoryEnabled: true,
    claudeMcp: [],
    keepAwakeOnAc: false,
    mcpTools: {},
    voiceUsage: {
      monthUsd: 0,
      monthCalls: 0,
      allUsd: 0,
      allCalls: 0,
      monthTokens: 0,
      allTokens: 0,
      monthSubscriptionTokens: 0,
      allSubscriptionTokens: 0,
      monthCredits: 0,
      allCredits: 0,
    },
    ...extra,
  }) as HostInfoEvent;

beforeEach(() => {
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
});

describe('the host roster', () => {
  it('is seeded whole by the greeting, replacing what was held, and an empty one still counts as seen', () => {
    expect(hostLinkState(presence())).toBe('unknown');
    presence().setHosts([]);
    expect(hostLinkState(presence())).toBe('offline');
    presence().setHosts([
      host('a', true, {
        registeredName: 'Mac',
        accounts: [{ backendId: 'claude', connected: true, accountEmail: null }] as never,
      }),
    ]);
    expect(hostLinkState(presence())).toBe('online');
    expect(presence().hosts['a']?.accounts['claude']?.seq).toBe(1);
    presence().setHosts([host('b')]);
    expect(Object.keys(presence().hosts)).toEqual(['b']);
    expect(presence().hosts['b']?.registeredName).toBeNull();
  });

  it('keeps hostOnline as the any-host-up aggregate through every change', () => {
    presence().setHosts([host('a', true), host('b', true)]);
    presence().setHostOnline('a', false, 'closed');
    expect(presence().hostOnline).toBe(true);
    expect(presence().hosts['a']).toMatchObject({ online: false, offlineReason: 'closed' });
    const gone = presence().hosts['a']!.offlineAt;
    presence().setHostOnline('a', false);
    expect(presence().hosts['a']!.offlineAt).toBe(gone);
    presence().setHostOnline('a', true);
    expect(presence().hosts['a']).toMatchObject({
      online: true,
      offlineReason: null,
      offlineAt: null,
    });
    presence().removeHost('a');
    presence().removeHost('b');
    expect(presence().hostOnline).toBe(false);
  });

  it('forgets a removed host whole, leaves the others the same objects, and ignores one it never had', () => {
    presence().setHosts([host('a', true), host('b')]);
    const b = presence().hosts['b'];
    const hosts = presence().hosts;
    presence().removeHost('nope');
    expect(presence().hosts).toBe(hosts);
    presence().removeHost('a');
    expect(Object.keys(presence().hosts)).toEqual(['b']);
    expect(presence().hosts['b']).toBe(b);
    presence().setHostOnline('a', true);
    expect(presence().hosts['a']).toMatchObject({ host: null, accounts: {} });
  });

  it('stores a host report, each backend account with a count of the reports seen, and the folders', () => {
    presence().setHostReport(report('a', { defaultModel: 'm1' }));
    expect(presence().hosts['a']?.host).toMatchObject({ hostName: 'a' });
    expect('type' in presence().hosts['a']!.host!).toBe(false);
    const account = {
      type: 'host.account' as const,
      hostId: 'a',
      backendId: 'claude',
      connected: true,
      accountEmail: null,
    };
    presence().setHostAccount(account);
    presence().setHostAccount(account);
    expect(presence().hosts['a']?.accounts['claude']?.seq).toBe(2);
    expect(hostAccount(presence().hosts, 'a', 'claude')?.seq).toBe(2);
    expect(hostAccount(presence().hosts, 'a', 'other')).toBeNull();
    expect(hostAccount(presence().hosts, null, 'claude')).toBeNull();
    expect(hostAccount(presence().hosts, '', 'claude')).toBeNull();
    presence().setHostFolders('a', ['/r'], ['/x']);
    expect(presence().hosts['a']?.folders).toEqual({ roots: ['/r'], recent: ['/x'] });
  });

  it('names a host by its report, else its registered name, and by nothing else', () => {
    expect(hostNameOf({ host: { hostName: 'Mac' } as never, registeredName: 'Old' })).toBe('Mac');
    expect(hostNameOf({ host: null, registeredName: 'Mac' })).toBe('Mac');
    expect(hostNameOf({ host: null, registeredName: null })).toBeNull();
    expect(hostNameOf(undefined)).toBeNull();
    presence().setHosts([host('a', false, { registeredName: 'Alpha' })]);
    let names: Record<string, string> = {};
    act(() => {
      create(createElement(() => ((names = useHostNames()), null)));
    });
    expect(names).toEqual({ a: 'Alpha' });
  });

  it('says so, loudly, when the server lists a host with an empty name', () => {
    presence().setHosts([host('a', false, { registeredName: '' })]);
    expect(toasts.errors.at(-1)!.title).toEqual(errorCopy.title('hostUnnamed'));
    expect(hostNameOf(presence().hosts['a'])).toBeNull();
  });

  it('leaves a host with an empty name out of the names, and says so for either source of the name', () => {
    presence().setHosts([
      host('a', false, { registeredName: 'Alpha' }),
      host('b', false, { host: { hostName: '' } as never }),
    ]);
    expect(toasts.errors.at(-1)!.title).toEqual(errorCopy.title('hostUnnamed'));
    let names: Record<string, string> = {};
    act(() => {
      create(createElement(() => ((names = useHostNames()), null)));
    });
    expect(names).toEqual({ a: 'Alpha' });
  });

  it('makes a row for a host it hears of before the greeting named it', () => {
    presence().setHostAccount({
      type: 'host.account',
      hostId: 'x',
      backendId: 'claude',
      connected: true,
      accountEmail: null,
    });
    presence().setHostFolders('y', [], []);
    presence().setHosts([host('z')]);
    presence().setHostOnline('z', false);
    expect(presence().hosts['z']?.offlineAt).toEqual(expect.any(Number));
    expect(Object.keys(presence().hosts)).toEqual(['z']);
    presence().setHostFolders('y', [], []);
    presence().setHostAccount({
      type: 'host.account',
      hostId: 'x',
      backendId: 'claude',
      connected: true,
      accountEmail: null,
    });
    expect(Object.keys(presence().hosts).sort()).toEqual(['x', 'y', 'z']);
  });

  it('picks a default host only when one is unambiguous, and a catalogue host otherwise', () => {
    expect(defaultHostId({})).toBeNull();
    presence().setHosts([host('only')]);
    expect(catalogueHostId(presence().hosts)).toBe('only');
    expect(catalogueHostId({})).toBeNull();
    presence().setHosts([host('b'), host('a')]);
    expect(defaultHostId(presence().hosts)).toBeNull();
    expect(catalogueHostId(presence().hosts)).toBe('a');
    presence().setHostOnline('b', true);
    expect(defaultHostId(presence().hosts)).toBe('b');
    presence().setHostOnline('a', true);
    expect(defaultHostId(presence().hosts)).toBeNull();
    expect(catalogueHostId(presence().hosts)).toBe('a');
    presence().removeHost('a');
    expect(defaultHostId(presence().hosts)).toBe('b');
  });

  it('reads the default model of a named host, and nothing for none', () => {
    presence().setHostReport(report('a', { defaultModel: 'm1' }));
    expect(hostDefaultModel(presence().hosts, 'a')).toBe('m1');
    expect(hostDefaultModel(presence().hosts, 'z')).toBeNull();
    expect(hostDefaultModel(presence().hosts, '')).toBeNull();
    expect(hostDefaultModel(presence().hosts, null)).toBeNull();
  });
});

describe('the link', () => {
  it('forgets which hosts are up whenever it is not connected, and counts closes and opens', () => {
    presence().setHosts([host('a', true)]);
    presence().setConnection('connected');
    expect(hostLinkState(presence())).toBe('online');
    presence().setConnection('reconnecting');
    expect(hostLinkState(presence())).toBe('unknown');
    presence().noteWsClose({ code: 1006, reason: 'x', at: 1 });
    presence().noteWsClose({ code: 1006, reason: 'x', at: 2 });
    expect(presence()).toMatchObject({ failedAttempts: 2, lastClose: { at: 2 } });
    presence().setNextRetryAt(5);
    presence().noteWsOpen('ws://x');
    expect(presence()).toMatchObject({ wsUrl: 'ws://x', everConnected: false, failedAttempts: 2 });
    presence().noteGreeted();
    expect(presence()).toMatchObject({ everConnected: true, failedAttempts: 0, nextRetryAt: null });
    presence().setUpdateNeeded('apk');
    presence().setAuthRejected('revoked');
    presence().setIdentity('acct', 'surf');
    expect(presence()).toMatchObject({
      updateNeeded: 'apk',
      authRejected: 'revoked',
      accountId: 'acct',
      surfaceId: 'surf',
    });
  });
});

describe('a doubted link', () => {
  it('is asked to prove itself, and says so when it does', () => {
    const h = harness({ active: false });
    registerPresenceEvents(h.conn);
    const socket = h.greeted();
    const proven = vi.fn();
    const off = linkProven.subscribe(proven);
    linkSuspect.emit();
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.heartbeat' });
    socket.receive({ type: 'surface.heartbeat_ack' });
    expect(proven).toHaveBeenCalledOnce();
    off();
    h.conn.close();
  });
});

describe('the network coming back', () => {
  it('dials at once and drops the failed dial from when there was none', () => {
    const h = harness({ active: false });
    registerPresenceEvents(h.conn);
    h.opened().drop(1006);
    usePresenceStore.getState().setHasInternet(false);
    expect(usePresenceStore.getState().dialFailed).toBe(true);
    const dials = FakeSocket.instances.length;
    usePresenceStore.getState().setHasInternet(true);
    expect(usePresenceStore.getState().dialFailed).toBe(false);
    expect(FakeSocket.instances).toHaveLength(dials + 1);
    h.conn.close();
  });
});

describe('the network changing under an open link', () => {
  it('redials at once when the route changes, and leaves the link alone when a report repeats it or says none', () => {
    vi.useFakeTimers();
    const h = harness({ active: false });
    registerPresenceEvents(h.conn);
    const presence = usePresenceStore.getState();
    presence.setHasInternet(true, 'wifi');
    const socket = h.greeted();
    vi.advanceTimersByTime(3000);
    const before = socket.frames.length;
    presence.setHasInternet(true, 'wifi');
    presence.setHasInternet(false);
    expect(socket.frames).toHaveLength(before);
    expect(FakeSocket.instances).toHaveLength(1);
    presence.setHasInternet(true, 'cellular');
    expect(FakeSocket.instances).toHaveLength(2);
    presence.setHasInternet(true, 'cellular');
    expect(FakeSocket.instances).toHaveLength(2);
    h.conn.close();
  });

  it('the first report is a state: it dials nothing', () => {
    const h = harness({ active: false });
    registerPresenceEvents(h.conn);
    const dials = FakeSocket.instances.length;
    usePresenceStore.getState().setHasInternet(true, 'wifi');
    usePresenceStore.getState().setHasInternet(true, 'wifi');
    expect(FakeSocket.instances).toHaveLength(dials);
    h.conn.close();
  });
});

describe('what the connection says of hosts', () => {
  it('seeds from the greeting, follows host frames, and tells others when a host goes or returns', () => {
    const h = harness();
    registerPresenceEvents(h.conn);
    const returned = vi.fn();
    const lost = vi.fn();
    const changed = vi.fn();
    const unauthenticated = vi.fn();
    h.conn.listen(hostReturned, returned);
    h.conn.listen(hostLost, lost);
    h.conn.listen(hostAccountChanged, changed);
    h.conn.listen(hostUnauthenticated, unauthenticated);
    const socket = h.greeted({ hosts: [host('a', true)] });
    expect(presence()).toMatchObject({
      connection: 'connected',
      accountId: 'acct',
      surfaceId: 'surface',
    });
    expect(presence().wsUrl).toBe('ws://test/ws');
    socket.receive({ type: 'host.online', hostId: 'a' });
    expect(returned).not.toHaveBeenCalled();
    socket.receive({ type: 'host.offline', hostId: 'a', reason: 'gone' });
    expect(lost).toHaveBeenCalledWith('a');
    socket.receive({ type: 'host.online', hostId: 'a' });
    expect(returned).toHaveBeenCalledTimes(1);
    socket.receive({ ...report('a', { defaultModel: 'm' }) });
    expect(presence().hosts['a']?.host?.hostName).toBe('a');
    socket.receive({
      type: 'host.account',
      hostId: 'a',
      backendId: 'claude',
      connected: true,
      accountEmail: null,
    });
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ previous: undefined }));
    socket.receive({
      type: 'host.unauthenticated',
      hostId: 'a',
      backendId: 'claude',
      reason: 'expired',
    });
    expect(unauthenticated).toHaveBeenCalledWith({ hostId: 'a', reason: 'expired' });
    expect(presence().hosts['a']?.accounts['claude']?.connected).toBe(false);
    socket.receive({ type: 'host.removed', hostId: 'a' });
    expect(presence().hosts['a']).toBeUndefined();
    socket.close(1006, 'x');
    expect(presence().failedAttempts).toBe(1);
    expect(authOk()).toBeTruthy();
  });
});
