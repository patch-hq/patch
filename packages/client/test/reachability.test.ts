import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  diagnoseReachability,
  probeErrorFailure,
  probeStatusFailure,
  usePresenceStore,
  type ReachProbes,
} from '../src/index.js';

const host = (online: boolean, lastSeenAt: number | null, name: string) =>
  ({
    hostId: name,
    online,
    lastSeenAt,
    host: { hostName: name },
    accounts: {},
    folders: null,
  }) as never;

const probes = (over: Partial<ReachProbes> = {}): ReachProbes => ({
  hasInternet: () => true,
  probeServer: async () => ({ ok: true }),
  ...over,
});

beforeEach(() =>
  usePresenceStore.setState({ hosts: { a: host(true, 5, 'Laptop'), b: host(false, 9, 'Desk') } }),
);

describe('reachability', () => {
  it('has no diagnosis, and probes nothing, when the phone has no internet', async () => {
    const probeServer = vi.fn();
    expect(await diagnoseReachability(probes({ hasInternet: () => false, probeServer }))).toEqual({
      kind: 'offline',
    });
    expect(probeServer).not.toHaveBeenCalled();
  });

  it('reads each host from the server when the server answers', async () => {
    const r = await diagnoseReachability(probes());
    if (r.kind !== 'chain') throw new Error('expected a chain');
    expect(r.hosts.map((h) => [h.label, h.state.kind])).toEqual([
      ['Laptop', 'reachable'],
      ['Desk', 'notAnswering'],
    ]);
  });

  it('a server that does not answer makes every host "can\'t check", with when each was last seen', async () => {
    const r = await diagnoseReachability(
      probes({ probeServer: async () => ({ ok: false, reason: 'HTTP 502' }) }),
    );
    if (r.kind !== 'chain') throw new Error('expected a chain');
    expect(r.server.state).toEqual({ kind: 'notAnswering', reason: 'HTTP 502' });
    expect(r.hosts.map((h) => h.state)).toEqual([
      { kind: 'cantCheck', lastSeenAt: 5 },
      { kind: 'cantCheck', lastSeenAt: 9 },
    ]);
  });

  it('costs one probe however many hosts there are', async () => {
    usePresenceStore.setState({
      hosts: Object.fromEntries(
        Array.from({ length: 1000 }, (_, i) => [`h${i}`, host(true, i, `h${i}`)]),
      ),
    });
    const probeServer = vi.fn(async () => ({ ok: true as const }));
    const r = await diagnoseReachability(probes({ probeServer }));
    expect(r.kind === 'chain' && r.hosts).toHaveLength(1000);
    expect(probeServer).toHaveBeenCalledOnce();
  });

  it('names a host by what it reports, else what it was registered as, else nothing; carries the reasons it gave', async () => {
    usePresenceStore.setState({
      hosts: {
        a: {
          hostId: 'a',
          online: false,
          lastSeenAt: 1,
          host: null,
          registeredName: 'Reg',
          offlineReason: 'asleep',
          accounts: {},
          folders: null,
        } as never,
        b: {
          hostId: 'b',
          online: true,
          lastSeenAt: 1,
          host: null,
          accounts: {},
          folders: null,
        } as never,
      },
    });
    const r = await diagnoseReachability(
      probes({ probeServer: async () => ({ ok: true, detail: 'v1' }) }),
    );
    if (r.kind !== 'chain') throw new Error('expected a chain');
    expect(r.server.state).toEqual({ kind: 'reachable', detail: 'v1' });
    expect(r.hosts.map((h) => h.label)).toEqual(['Reg', null]);
    expect(r.hosts[0]!.state).toMatchObject({ reason: 'asleep' });
    const down = await diagnoseReachability(
      probes({ probeServer: async () => ({ ok: false, reason: 'HTTP 500', fix: 'wait' }) }),
    );
    expect(down.kind === 'chain' && down.server.state).toEqual({
      kind: 'notAnswering',
      reason: 'HTTP 500',
      fix: 'wait',
    });
  });
});

describe('why the server did not answer', () => {
  it('says a proxy’s gateway errors mean the server is down, and other statuses plainly', () => {
    for (const status of [502, 503, 504])
      expect(probeStatusFailure(status).reason).toBe(
        `the proxy in front of Patch says the server is down (HTTP ${status})`,
      );
    expect(probeStatusFailure(500)).toEqual({ ok: false, reason: 'the server answered HTTP 500' });
  });

  it('names a failed address lookup, a refusal, a timeout and a TLS failure', () => {
    const reason = (m: string, name = 'Error'): string =>
      probeErrorFailure(Object.assign(new Error(m), { name })).reason;
    expect(reason('getaddrinfo ENOTFOUND patch.example')).toMatch(/looked up \(DNS\)/);
    expect(reason('connect ECONNREFUSED 10.0.0.1:443')).toBe('the server refused the connection');
    expect(reason('The operation timed out', 'TimeoutError')).toBe(
      'the server did not answer in time',
    );
    expect(reason('SSL handshake failed')).toMatch(/\(TLS\)/);
  });

  it('gives the error’s own words when nothing matches', () => {
    expect(probeErrorFailure(new Error('weird'))).toMatchObject({ reason: 'weird' });
    expect(probeErrorFailure('plain')).toMatchObject({ reason: 'plain' });
  });
});
