// `patch_host_log` and `patch logs --host`: a host's daemon log read by the
// server, the host named or found as the owner of a chat.

import { makeRefuseAway } from '../src/host-away-refusal.js';
import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { attachHostLogRelay, readHostLog } from '../src/host-log.js';
import type { HostFilesClient } from '../src/host-files-routes.js';

const logger = pino({ level: 'silent' });

type Request = Parameters<HostFilesClient['request']>[2];

function world(opts: { online?: boolean; log?: string } = {}) {
  const hosts = [
    { hostId: 'host-a', hostName: 'Mac' },
    { hostId: 'host-b', hostName: 'Box' },
  ];
  const online = new Set(opts.online === false ? [] : ['host-a', 'host-b']);
  const asked: { hostId: string; body: Request }[] = [];
  const hostFiles: HostFilesClient = {
    request: async (hostId, _surface, body) => {
      asked.push({ hostId, body });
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
  const registry = {
    isRegisteredHost: (id: string) => hosts.some((h) => h.hostId === id),
    hostLabel: (id: string) => hosts.find((h) => h.hostId === id)?.hostName ?? id,
    namedHosts: () => hosts,
  } as never;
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
  const refuseAway = makeRefuseAway(registry, { hostAwayKind: () => 'offline' });
  attachHostLogRelay({ logger, registry, hostLink, hostFiles, roster, refuseAway });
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
  return { asked, ask, sent, deps: { registry, hostLink, hostFiles, refuseAway } };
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

  it('takes the asking host by name or id prefix', async () => {
    const w = world();
    expect(await w.ask({ host: 'mac' })).toMatchObject({ ok: true, result: { hostId: 'host-a' } });
    expect(await w.ask({ host: 'host-a' })).toMatchObject({
      ok: true,
      result: { hostId: 'host-a' },
    });
  });

  it("refuses another host's log, named or through a chat, and reads nothing", async () => {
    const w = world();
    for (const request of [{ host: 'host-b' }, { chatId: 'c2' }]) {
      const answer = await w.ask(request);
      expect(answer).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(answer.error?.message).toContain('needs a person on a surface');
    }
    expect(w.asked).toEqual([]);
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
