// `PATCH_JOIN_CODE=<code> ./install` (spec/10 § Host registration, spec/11 § Host
// installation): the code from an Add a computer or server command, redeemed
// against the server's own address or through its relay, with the installer's
// stages reported back.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePairingUri } from '@patch/wire';
import { runInstaller } from '../src/installer/main.js';
import type { InstallerContext } from '../src/installer/types.js';
import { readMachineSettings } from '../src/installer/machineSettings.js';
import { parseJoinCode, relayFetch } from '../src/installer/join.js';
import { relayBridgeEnv } from '../src/relayBridge.js';
import type { ServiceDefinition, ServiceOps } from '../src/installer/service/index.js';

const tmps: string[] = [];
const mkTmp = (p: string): string => {
  const d = mkdtempSync(join(tmpdir(), p));
  tmps.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function artifact(): string {
  const dir = mkTmp('patch-join-art-');
  writeFileSync(
    join(dir, 'build-info.json'),
    JSON.stringify({
      version: '9.9.9',
      gitSha: 'abc',
      builtAt: '2026-01-01T00:00:00.000Z',
      target: 'linux-x64',
    }),
  );
  writeFileSync(join(dir, 'host.mjs'), '//\n');
  writeFileSync(join(dir, 'node'), '#!/bin/sh\n');
  writeFileSync(join(dir, 'install'), '#!/bin/sh\n');
  mkdirSync(join(dir, 'skill', 'patch-cli'), { recursive: true });
  writeFileSync(join(dir, 'skill', 'patch-cli', 'SKILL.md'), '# patch-cli\n');
  return dir;
}

function ops(): ServiceOps & { defs: ServiceDefinition[] } {
  const o = {
    defs: [] as ServiceDefinition[],
    async register(def: ServiceDefinition) {
      o.defs.push(def);
      return { unitPath: '/unit', notes: [] };
    },
    async start() {},
    async status() {
      return 'active';
    },
    async runState() {
      return { running: true, pid: 1, detail: 'active (running)' };
    },
  };
  return o;
}

/** A server that accepts any code it was told about, and records what it was sent. */
function fakeServer(known: string) {
  const calls: { path: string; body: unknown }[] = [];
  const handle = async (
    path: string,
    body: unknown,
  ): Promise<{ status: number; json: unknown }> => {
    calls.push({ path, body });
    const code =
      (body as { code?: string; nonce?: string } | undefined)?.code ??
      (body as { nonce?: string } | undefined)?.nonce;
    if (path.startsWith('/api/auth/daemon/join/progress')) {
      return code === known
        ? { status: 200, json: { ok: true } }
        : { status: 404, json: { error: 'unknown code' } };
    }
    if (path.startsWith('/api/auth/daemon/register/complete'))
      return { status: 200, json: { daemonKey: 'DKEY' } };
    return { status: 404, json: {} };
  };
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const r = await handle(
      `${u.pathname}${u.search}`,
      init?.body ? JSON.parse(String(init.body)) : undefined,
    );
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch;
  return { calls, fetchImpl, handle };
}

function ctx(home: string, argv: string[], over: Partial<InstallerContext> = {}, join?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const c: InstallerContext = {
    artifactDir: artifact(),
    argv,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    platform: 'linux',
    arch: 'x64',
    uid: 501,
    provisionSandbox: async () => {},
    runStatePollMs: 1,
    ...over,
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      ...over.env,
      ...(join === undefined ? {} : { PATCH_JOIN_CODE: join }),
    },
  };
  return { c, out, err };
}

describe('the join code', () => {
  it('is a bare nonce, or a pairing code naming a relay', () => {
    expect(parseJoinCode('abc')).toEqual({ nonce: 'abc' });
    const relay = { url: 'wss://r.example', channel: 'ch', serverKey: 'pk' };
    expect(parseJoinCode(encodePairingUri({ nonce: 'n', relay, release: 'dev-1' }))).toEqual({
      nonce: 'n',
      relay,
    });
  });
  it('refuses an empty or malformed code rather than guessing', () => {
    expect(() => parseJoinCode('  ')).toThrow(/needs the code/);
    expect(() => parseJoinCode('patch-pair://?nonce=n')).toThrow();
  });
});

describe('a code is never taken as an argument', () => {
  it.each([['--join'], ['--code']])('refuses %s, contacting nobody', async (flag) => {
    const home = mkTmp('patch-home-');
    const s = fakeServer('CODE1');
    const o = ops();
    const { c, err } = ctx(home, [flag, 'CODE1', '--server', 'https://patch.example'], {
      fetchImpl: s.fetchImpl,
      serviceOps: o,
    });
    expect((await runInstaller(c)).code).toBe(64);
    expect(err.join('\n')).toContain('Copy a fresh command');
    expect(s.calls).toEqual([]);
    expect(o.defs).toHaveLength(0);
  });

  it('keeps the code out of every URL and out of the service’s environment', async () => {
    const home = mkTmp('patch-home-');
    const s = fakeServer('SECRETCODE');
    const o = ops();
    const { c } = ctx(
      home,
      ['--server', 'https://patch.example'],
      { fetchImpl: s.fetchImpl, serviceOps: o },
      'SECRETCODE',
    );
    expect((await runInstaller(c)).code).toBe(0);
    expect(s.calls.map((x) => x.path).join(' ')).not.toContain('SECRETCODE');
    expect(JSON.stringify(o.defs[0]!.env)).not.toContain('SECRETCODE');
  });
});

describe('a join over the server’s own address', () => {
  it('redeems the code, reports its stages in order, and installs', async () => {
    const home = mkTmp('patch-home-');
    const s = fakeServer('CODE1');
    const o = ops();
    const { c, out } = ctx(
      home,
      ['--server', 'https://patch.example'],
      {
        fetchImpl: s.fetchImpl,
        serviceOps: o,
        env: { PATCH_JOIN_DOWNLOAD_BYTES: '83886080' },
      },
      'CODE1',
    );
    const res = await runInstaller(c);
    expect(res.code).toBe(0);
    const stages = s.calls
      .filter((x) => x.path.includes('/join/progress'))
      .map((x) => (x.body as { stage: string }).stage);
    expect(stages).toEqual(['connected', 'download', 'start', 'done']);
    const dl = s.calls.find((x) => (x.body as { stage?: string })?.stage === 'download')!.body as {
      bytes: number;
      total: number;
    };
    expect(dl).toMatchObject({ bytes: 83886080, total: 83886080 });
    expect(s.calls.some((x) => x.path.includes('/register/complete'))).toBe(true);
    expect(o.defs[0]!.env['PATCH_SERVER_URL']).toBe('https://patch.example');
    expect(o.defs[0]!.env['PATCH_RELAY_URL']).toBeUndefined();
    expect(out.join('\n')).toContain('Connected');
  });

  it('stops, saying the code may have expired, when the server does not know it', async () => {
    const home = mkTmp('patch-home-');
    const s = fakeServer('OTHER');
    const o = ops();
    const { c, err } = ctx(
      home,
      ['--server', 'https://patch.example'],
      { fetchImpl: s.fetchImpl, serviceOps: o },
      'STALE',
    );
    const res = await runInstaller(c);
    expect(res.code).toBe(75);
    expect(err.join('\n')).toContain('expired');
    expect(o.defs).toHaveLength(0);
  });

  it('reports a failed install in the installer’s own words', async () => {
    const home = mkTmp('patch-home-');
    const s = fakeServer('CODE2');
    const o = ops();
    o.start = async () => {
      throw new Error('systemd refused');
    };
    const { c } = ctx(
      home,
      ['--server', 'https://patch.example'],
      { fetchImpl: s.fetchImpl, serviceOps: o },
      'CODE2',
    );
    expect((await runInstaller(c)).code).toBe(69);
    const failed = s.calls.find((x) => (x.body as { stage?: string })?.stage === 'failed');
    expect((failed!.body as { message: string }).message).toContain('systemd refused');
  });
});

describe('a join through the relay', () => {
  const relay = { url: 'wss://r.example', channel: 'ch', serverKey: 'pk' };

  it('registers through the relay and leaves the host dialling a loopback bridge to it', async () => {
    const home = mkTmp('patch-home-');
    const s = fakeServer('CODE3');
    const o = ops();
    let closed = false;
    const uri = encodePairingUri({ nonce: 'CODE3', relay, release: 'dev-1.2.3' });
    const { c } = ctx(
      home,
      [],
      {
        serviceOps: o,
        relayConnect: async (r) => {
          expect(r).toEqual(relay);
          return {
            fetch: async (path: string, init?: { body?: string | Uint8Array | null }) => {
              const out = await s.handle(
                path,
                init?.body ? JSON.parse(String(init.body)) : undefined,
              );
              return {
                status: out.status,
                statusText: '',
                headers: { 'content-type': 'application/json' },
                body: new TextEncoder().encode(JSON.stringify(out.json)),
              };
            },
            close: () => {
              closed = true;
            },
            onClose: () => () => undefined,
          } as never;
        },
      },
      uri,
    );
    const res = await runInstaller(c);
    expect(res.code).toBe(0);
    expect(closed).toBe(true);
    const env = o.defs[0]!.env;
    expect(env['PATCH_RELAY_URL']).toBe(relay.url);
    expect(env['PATCH_RELAY_CHANNEL']).toBe('ch');
    expect(env['PATCH_RELAY_SERVER_KEY']).toBe('pk');
    const port = Number(env['PATCH_RELAY_BRIDGE_PORT']);
    expect(port).toBeGreaterThan(0);
    expect(env['PATCH_SERVER_URL']).toBe(`http://127.0.0.1:${port}`);
    expect(env['PATCH_SERVER_WS_URL']).toBe(`ws://127.0.0.1:${port}/ws`);
    expect(readMachineSettings(join(home, '.patch')).relay).toEqual({ ...relay, port });
    expect(readFileSync(join(home, '.patch', 'machine.json'), 'utf8')).not.toContain('CODE3');
    expect(
      s.calls
        .filter((x) => x.path.includes('/join/progress'))
        .map((x) => (x.body as { stage: string }).stage),
    ).toEqual(['connected', 'start', 'done']);
  });

  it('says what to do when the relay cannot be reached', async () => {
    const home = mkTmp('patch-home-');
    const o = ops();
    const { c, err } = ctx(
      home,
      [],
      {
        serviceOps: o,
        relayConnect: async () => {
          throw new Error('relay refused');
        },
      },
      encodePairingUri({ nonce: 'N', relay }),
    );
    expect((await runInstaller(c)).code).toBe(75);
    expect(err.join('\n')).toMatch(/relay refused[\s\S]*Patch is open/);
    expect(o.defs).toHaveLength(0);
  });

  it('relayFetch dials again once its session has been closed', async () => {
    const sessions: { closed: boolean }[] = [];
    const f = await relayFetch(relay, async () => {
      const session = {
        closed: false,
        fetch: async () => ({
          status: 200,
          statusText: 'OK',
          headers: {},
          body: new TextEncoder().encode(String(sessions.length)),
        }),
        close: () => undefined,
        onClose: () => () => undefined,
      };
      sessions.push(session);
      return session as never;
    });
    expect(await (await f.fetchImpl('http://127.0.0.1:1/a')).text()).toBe('1');
    sessions[0]!.closed = true;
    expect(await (await f.fetchImpl('http://127.0.0.1:1/b')).text()).toBe('2');
  });

  it('relayFetch hands the server’s answer back as an ordinary response', async () => {
    const f = await relayFetch(
      relay,
      async () =>
        ({
          fetch: async (path: string) => ({
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ path })),
          }),
          close: () => undefined,
          onClose: () => () => undefined,
        }) as never,
    );
    const res = await f.fetchImpl('http://127.0.0.1:1/api/x?y=1');
    expect(await res.json()).toEqual({ path: '/api/x?y=1' });
  });
});

describe('the host’s relay environment', () => {
  it('is absent for a host that dials its server directly', () => {
    expect(relayBridgeEnv({})).toBeNull();
  });
  it('is read whole, and a half-set one is an error', () => {
    expect(
      relayBridgeEnv({
        PATCH_RELAY_URL: 'wss://r',
        PATCH_RELAY_CHANNEL: 'c',
        PATCH_RELAY_SERVER_KEY: 'k',
        PATCH_RELAY_BRIDGE_PORT: '4555',
      }),
    ).toEqual({ url: 'wss://r', channel: 'c', serverKey: 'k', port: 4555 });
    expect(() => relayBridgeEnv({ PATCH_RELAY_URL: 'wss://r' })).toThrow(/half configured/);
  });
});
