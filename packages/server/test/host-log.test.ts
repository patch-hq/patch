// `patch_host_log` and `patch logs --host`: a host's daemon log read by the
// server, the host named or found as the owner of a chat.

import { makeRefuseAway } from '../src/host-away-refusal.js';
import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import { HOST_CALLER_ID, type WireEvent } from '@patch/wire';
import { attachHostLogRelay, readHostLog } from '../src/host-log.js';
import type { HostFilesClient } from '../src/host-files-routes.js';
import type { Permissions } from '../src/permissions/permit.js';

const logger = pino({ level: 'silent' });

type Request = Parameters<HostFilesClient['ask']>[2];

const refusal = { error: 'sensitive_off', message: 'Not allowed.' } as const;

function world(opts: { online?: boolean; log?: string; allowed?: boolean } = {}) {
  const permit = vi.fn<Permissions['permit']>(async ({ freeInOrdinary, asker }) =>
    opts.allowed || (freeInOrdinary && !asker.restricted) ? { ok: true } : { ok: false, refusal },
  );
  const hosts = [
    { hostId: 'host-a', hostName: 'Mac' },
    { hostId: 'host-b', hostName: 'Box' },
  ];
  const online = new Set(opts.online === false ? [] : ['host-a', 'host-b']);
  const asked: { hostId: string; body: Request }[] = [];
  const registry = {
    isRegisteredHost: (id: string) => hosts.some((h) => h.hostId === id),
    hostLabel: (id: string) => hosts.find((h) => h.hostId === id)?.hostName ?? id,
    namedHosts: () => hosts,
  } as never;
  const refuseAway = makeRefuseAway(registry, { hostAwayKind: () => 'offline' });
  const hostFiles: Pick<HostFilesClient, 'ask'> = {
    ask: async (hostId, _surface, body) => {
      asked.push({ hostId, body });
      if (!online.has(hostId)) return { status: 503, refusal: refuseAway(hostId) };
      return (
        body.op === 'list'
          ? { ok: true, path: '/home/u/' }
          : {
              ok: true,
              path: body.op === 'read' ? body.path : '',
              content: opts.log ?? 'a\nb\nc\n',
            }
      ) as never;
    },
  };
  const sent: { hostId: string; event: WireEvent }[] = [];
  let handler: ((e: WireEvent, from: string | null) => void) | undefined;
  const hostLink = {
    isOnline: (id: string) => online.has(id),
    sendTo: (hostId: string, _s: string, event: WireEvent) => sent.push({ hostId, event }),
    onEvent: (h: typeof handler) => {
      handler = h;
      return () => undefined;
    },
  } as never;
  const roster = {
    get: async (id: string) =>
      id === 'c1' ? { hostId: 'host-a' } : id === 'c2' ? { hostId: 'host-b' } : undefined,
  } as never;
  attachHostLogRelay({
    logger,
    registry,
    hostLink,
    hostFiles,
    roster,
    permissions: { permit },
  });
  const ask = async (request: Record<string, unknown>) => {
    handler?.(
      {
        type: 'patch.host_log.request',
        requestId: 'r1',
        sourceChatId: 'src',
        ...request,
      } as WireEvent,
      'host-a',
    );
    await new Promise((r) => setTimeout(r, 0));
    return sent.at(-1)!.event as Extract<WireEvent, { type: 'patch.host_log.response' }>;
  };
  return { asked, ask, sent, permit, deps: { registry, hostFiles } };
}

describe('readHostLog', () => {
  it('reads the last lines of the log under the host home', async () => {
    const w = world();
    const out = await readHostLog(w.deps, 'host-a', 2);
    expect(out).toEqual({
      ok: true,
      result: { hostId: 'host-a', path: '/home/u/.patch/logs/daemon.log', lines: ['b', 'c'] },
    });
  });

  it('refuses an offline host, and says so', async () => {
    const out = await readHostLog(world({ online: false }).deps, 'host-a', 5);
    expect(out).toMatchObject({ ok: false, error: { code: 'daemon_unavailable' } });
  });

  it('refuses a host the account does not have', async () => {
    const out = await readHostLog(world().deps, 'ghost', 5);
    expect(out).toMatchObject({ ok: false, error: { code: 'host_not_registered' } });
  });
});

describe('patch.host_log.request', () => {
  it('finds the host that owns a chat, so the agent never names one', async () => {
    const w = world();
    const answer = await w.ask({ chatId: 'c1', lines: 1 });
    expect(answer).toMatchObject({ ok: true, result: { hostId: 'host-a', lines: ['c'] } });
    expect(w.asked.every((a) => a.hostId === 'host-a')).toBe(true);
  });

  it('reads its own log to a turn outside content started only once that is allowed', async () => {
    for (const request of [{ chatId: 'c1' }, { host: 'host-a' }]) {
      const w = world();
      expect(await w.ask({ ...request, restricted: true })).toMatchObject({
        ok: false,
        sensitive: refusal,
      });
      expect(w.asked).toEqual([]);
    }
  });

  it('takes the asking host by name or id prefix', async () => {
    const w = world();
    expect(await w.ask({ host: 'mac' })).toMatchObject({ ok: true, result: { hostId: 'host-a' } });
    expect(await w.ask({ host: 'host-a' })).toMatchObject({
      ok: true,
      result: { hostId: 'host-a' },
    });
  });

  it("reads another host's log, named or through a chat, once the agent is allowed", async () => {
    const w = world({ allowed: true });
    for (const request of [{ host: 'host-b' }, { chatId: 'c2', approvalId: 'a1' }]) {
      expect(await w.ask(request)).toMatchObject({ ok: true, result: { hostId: 'host-b' } });
    }
    expect(w.asked.every((a) => a.hostId === 'host-b')).toBe(true);
    expect(w.permit).toHaveBeenLastCalledWith({
      asker: { hostId: 'host-a', chatId: 'src', approvalId: 'a1', restricted: undefined },
      uses: [
        {
          action: 'computer.diagnostics',
          subject: { computer: 'host-b', what: 'Reads its log' },
        },
      ],
      freeInOrdinary: false,
      runs: { op: 'patch.host_log.request', hostId: 'host-b', lines: 200 },
    });
  });

  it("reads nothing of another host's while the agent is not allowed, and says why", async () => {
    const w = world();
    for (const request of [{ host: 'host-b' }, { chatId: 'c2' }]) {
      expect(await w.ask(request)).toMatchObject({
        ok: false,
        error: { code: 'forbidden', message: 'Not allowed.' },
        sensitive: refusal,
      });
    }
    expect(w.asked).toEqual([]);
  });

  it("a person at a host reads another host's log without being asked", async () => {
    const w = world();
    const answer = await w.ask({ sourceChatId: HOST_CALLER_ID, host: 'host-b' });
    expect(answer).toMatchObject({ ok: true, result: { hostId: 'host-b' } });
    expect(w.permit).not.toHaveBeenCalled();
  });

  it('refuses an unknown chat, an unknown host and a request naming both or neither', async () => {
    const w = world();
    expect(await w.ask({ chatId: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'chat_not_found' },
    });
    expect(await w.ask({ host: 'zzz' })).toMatchObject({
      ok: false,
      error: { code: 'host_not_registered' },
    });
    expect(await w.ask({ host: 'Mac', chatId: 'c1' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_frame' },
    });
    expect(await w.ask({})).toMatchObject({ ok: false, error: { code: 'invalid_frame' } });
  });
});
