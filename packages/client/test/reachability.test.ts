import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diagnoseReachability, usePresenceStore, type ReachProbes } from '../src/index.js';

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

  it('names a host by what it reports, else what it was registered as, else its id; carries the reasons it gave', async () => {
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
    expect(r.hosts.map((h) => h.label)).toEqual(['Reg', 'b']);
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
