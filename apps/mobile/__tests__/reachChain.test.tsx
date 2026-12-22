// Settings → Connection: this phone → the Patch server → each host (spec/12 § Reachability).
// The probes are injected through `fetch`; nothing here reaches a network.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { usePresenceStore } from '@patch/client';
import { __setNetworkState } from './stubs/expo-network';
import { ReachChain } from '../src/components/settings/ReachChain';
import { diagnosePhone } from '../src/lib/reachProbes';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  actAsync,
  flush,
} from './testUtils/render';
import { reportHost, resetHosts, seedSettings } from './testUtils/settingsFixtures';

const answers = (server: Response | Error) =>
  vi.fn(async () => {
    if (server instanceof Error) throw server;
    return server;
  });

const healthy = () => new Response(JSON.stringify({ version: '1.4.2' }), { status: 200 });

beforeEach(() => {
  seedSettings();
  __setNetworkState({ isConnected: true, isInternetReachable: true });
  resetHosts();
  reportHost('home', { hostName: 'laptop' }, true);
  reportHost('office', { hostName: 'desktop' }, false);
});
afterEach(() => vi.unstubAllGlobals());

describe('diagnosePhone', () => {
  it('finds the server and each host as the server reports them', async () => {
    vi.stubGlobal('fetch', answers(healthy()));
    const chain = await diagnosePhone();
    expect(chain.kind).toBe('chain');
    if (chain.kind !== 'chain') return;
    expect(chain.server.state).toEqual({ kind: 'reachable', detail: 'Version 1.4.2' });
    expect(chain.hosts.map((h) => [h.label, h.state.kind])).toEqual([
      ['laptop', 'reachable'],
      ['desktop', 'notAnswering'],
    ]);
  });

  it('gives the server’s own words when it does not answer, and cannot check the hosts past it', async () => {
    vi.stubGlobal('fetch', answers(new Error('connection refused')));
    const chain = await diagnosePhone();
    if (chain.kind !== 'chain') throw new Error('expected a chain');
    expect(chain.server.state).toMatchObject({
      kind: 'notAnswering',
      reason: 'the server refused the connection',
    });
    expect(chain.hosts.every((h) => h.state.kind === 'cantCheck')).toBe(true);
  });

  it('says the HTTP status when the server answers badly', async () => {
    vi.stubGlobal('fetch', answers(new Response(null, { status: 502 })));
    const chain = await diagnosePhone();
    if (chain.kind !== 'chain') throw new Error('expected a chain');
    expect(chain.server.state).toMatchObject({
      reason: 'the proxy in front of Patch says the server is down (HTTP 502)',
    });
  });

  it('is offline, and probes nothing, when the OS says there is no network', async () => {
    const fetchSpy = answers(healthy());
    vi.stubGlobal('fetch', fetchSpy);
    __setNetworkState({ isConnected: false, isInternetReachable: false });
    expect(await diagnosePhone()).toEqual({ kind: 'offline' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('asks no third party whether there is internet', async () => {
    const fetchSpy = answers(healthy());
    vi.stubGlobal('fetch', fetchSpy);
    await diagnosePhone();
    expect(fetchSpy.mock.calls.map(([u]) => String(u))).toEqual([
      expect.stringContaining('healthz'),
    ]);
  });
});

describe('Connection page', () => {
  it('draws each node with its state', async () => {
    vi.stubGlobal('fetch', answers(healthy()));
    const r = renderRN(<ReachChain />);
    await actAsync(flush);
    expect(findAllHost(r.root, byTestId('reach-reachable'))).toHaveLength(3);
    expect(findAllHost(r.root, byTestId('reach-notAnswering'))).toHaveLength(1);
  });

  it('says there is no internet, and draws no chain, when the phone is offline', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    __setNetworkState({ isConnected: false, isInternetReachable: false });
    vi.stubGlobal('fetch', answers(healthy()));
    const r = renderRN(<ReachChain />);
    await actAsync(flush);
    expect(hasText(findHost(r.root, byTestId('reach-offline')), 'No internet on this phone.')).toBe(
      true,
    );
    expect(queryHost(r.root, byTestId('reach-reachable'))).toBeNull();
  });

  it('with the link down but internet up, shows the phone working and why the server is not', async () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    vi.stubGlobal('fetch', answers(new Response(null, { status: 502 })));
    const r = renderRN(<ReachChain />);
    await actAsync(flush);
    expect(findAllHost(r.root, byTestId('reach-reachable'))).toHaveLength(1);
    expect(
      hasText(
        findHost(r.root, byTestId('reach-notAnswering')),
        'Not answering: the proxy in front of Patch says the server is down (HTTP 502)',
      ),
    ).toBe(true);
    expect(findAllHost(r.root, byTestId('reach-cantCheck'))).toHaveLength(2);
  });

  it('asks again on Retry', async () => {
    const fetchSpy = answers(healthy());
    vi.stubGlobal('fetch', fetchSpy);
    const r = renderRN(<ReachChain />);
    await actAsync(flush);
    const before = fetchSpy.mock.calls.length;
    await actAsync(async () => {
      findHost(r.root, byTestId('reach-retry')).props['onPress']();
      await flush();
    });
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(before);
  });
});
