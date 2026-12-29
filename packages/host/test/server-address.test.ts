// The host dials its server over TLS, or on its own machine, and nowhere else
// unless its own environment says so (src/serverAddress.ts).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { InboxCursor } from '../src/inboxCursor.js';
import { runInstaller } from '../src/installer/main.js';
import { passThroughEnv } from '../src/installer/machineSettings.js';
import { Outbox } from '../src/outbox.js';
import { PLAIN_HTTP_OPT_IN, ServerAddressRefused, vetServerAddress } from '../src/serverAddress.js';
import { createServerLink } from '../src/serverLink.js';
import { ServerEndpoint } from '../src/server-move/endpoint.js';
import { createServerMove } from '../src/server-move/index.js';

const silent = pino({ level: 'silent' });
const allowed = { [PLAIN_HTTP_OPT_IN]: '1' };
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-server-address-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('vetServerAddress', () => {
  it.each(['https://patch.example.com', 'wss://patch.example.com/ws', 'https://192.168.1.5:3000'])(
    'allows TLS anywhere: %s',
    (address) => expect(vetServerAddress(address, {})).toBe(address),
  );

  it.each([
    'http://127.0.0.1:3000',
    'ws://127.0.0.1:3000/ws',
    'http://127.8.9.10',
    'http://localhost:3000',
    'http://[::1]:3000',
  ])('allows plain http on this computer: %s', (address) =>
    expect(vetServerAddress(address, {})).toBe(address),
  );

  it.each([
    'http://192.168.1.5:3000',
    'ws://server:3000/ws',
    'http://patch.example.com',
    'http://127.0.0.1.example.com',
    'http://localhost.example.com',
  ])('refuses plain http beyond it: %s', (address) => {
    expect(() => vetServerAddress(address, {})).toThrow(ServerAddressRefused);
    let message = '';
    try {
      vetServerAddress(address, {});
    } catch (err) {
      message = (err as Error).message;
    }
    // The address, why, and the one local setting that allows it.
    expect(message).toContain(address);
    expect(message).toContain('unencrypted');
    expect(message).toContain(`${PLAIN_HTTP_OPT_IN}=1`);
  });

  it('allows it when this host’s own environment says so, and only then', () => {
    expect(vetServerAddress('http://192.168.1.5:3000', allowed)).toBe('http://192.168.1.5:3000');
    expect(() => vetServerAddress('http://192.168.1.5:3000', { [PLAIN_HTTP_OPT_IN]: '0' })).toThrow(
      ServerAddressRefused,
    );
  });

  it('refuses what is not an http or WebSocket address, whatever is allowed', () => {
    expect(() => vetServerAddress('ftp://patch.example.com', allowed)).toThrow('ftp://');
    expect(() => vetServerAddress('patch.example.com', allowed)).toThrow('is not a URL');
  });
});

describe('a running host', () => {
  const open = (http: string, env: NodeJS.ProcessEnv, bridges: string[] = []) =>
    ServerEndpoint.open({
      patchHome: dir,
      http,
      ws: `${http.replace(/^http/, 'ws')}/ws`,
      env,
      relay: null,
      startBridge: async (relay) => {
        bridges.push(relay.url);
        return {} as never;
      },
    });

  it('hands out no address when the one it has is refused, and says why', async () => {
    const endpoint = await open('http://192.168.1.5:3000', {});
    expect(() => endpoint.http()).toThrow(ServerAddressRefused);
    expect(() => endpoint.ws()).toThrow(ServerAddressRefused);
    expect(endpoint.refusal()).toContain('http://192.168.1.5:3000');
    expect(endpoint.refusal()).toContain(PLAIN_HTTP_OPT_IN);
  });

  it('dials a TLS address, a loopback one, and an allowed plain one', async () => {
    expect((await open('https://patch.example.com', {})).ws()).toBe('wss://patch.example.com/ws');
    expect((await open('http://127.0.0.1:3000', {})).http()).toBe('http://127.0.0.1:3000');
    const lan = await open('http://192.168.1.5:3000', allowed);
    expect(lan.http()).toBe('http://192.168.1.5:3000');
    expect(lan.refusal()).toBeUndefined();
  });

  const move = (endpoint: ServerEndpoint, logged: unknown[]) =>
    createServerMove({
      hostId: 'h1',
      hostName: 'box',
      patchHome: dir,
      authHeaders: () => ({}),
      endpoint,
      logger: { error: (o: unknown) => logged.push(o) } as never,
      home: join(dir, 'server'),
    }).frames['server.endpoint'] as (event: WireEvent) => Promise<void>;
  const frame = (url: string): WireEvent =>
    ({
      type: 'server.endpoint',
      hostId: 'h1',
      relay: { url, channel: 'c', serverKey: 'sk' },
    }) as WireEvent;

  it('refuses a server.endpoint frame that names a plain address on another machine', async () => {
    const bridges: string[] = [];
    const logged: { err: Error }[] = [];
    const endpoint = await open('https://patch.example.com', {}, bridges);
    await move(endpoint, logged)(frame('ws://relay.example.com'));
    expect(bridges).toEqual([]);
    expect(endpoint.http()).toBe('https://patch.example.com');
    expect(existsSync(join(dir, 'server-endpoint.json'))).toBe(false);
    expect(logged[0]?.err).toBeInstanceOf(ServerAddressRefused);
    expect(logged[0]?.err.message).toContain('ws://relay.example.com');
  });

  it('follows a server.endpoint frame that names a TLS relay', async () => {
    const bridges: string[] = [];
    const endpoint = await open('https://patch.example.com', {}, bridges);
    await move(endpoint, [])(frame('wss://relay.example.com'));
    expect(bridges).toEqual(['wss://relay.example.com']);
    expect(endpoint.http()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('keeps its link down without dialling or retrying when the address is refused', async () => {
    vi.useFakeTimers();
    try {
      const endpoint = await open('http://192.168.1.5:3000', {});
      let dials = 0;
      const link = createServerLink({
        url: () => endpoint.ws(),
        daemonKey: 'the-key',
        clientVersion: '1',
        logger: silent,
        outbox: new Outbox({ path: join(dir, 'outbox.jsonl'), logger: silent }),
        inbox: new InboxCursor(join(dir, 'inbox.json')),
        backoffSchedule: [10],
        onFrame: () => {},
        wsFactory: () => {
          dials += 1;
          throw new Error('dialled a refused address');
        },
      } as Parameters<typeof createServerLink>[0]);
      link.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dials).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(link.diagnostics().online).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the opt-in belongs to the host machine', () => {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const sources = (d: string): string[] =>
    readdirSync(d).flatMap((name) => {
      const path = join(d, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
    });

  it('is named only by the rule and by the installer that carries it into the service unit', () => {
    const naming = sources(src)
      .filter((path) =>
        /PLAIN_HTTP_OPT_IN|PATCH_ALLOW_PLAIN_HTTP_SERVER/.test(readFileSync(path, 'utf8')),
      )
      .map((path) => path.slice(src.length + 1));
    expect(naming.sort()).toEqual(['installer/machineSettings.ts', 'serverAddress.ts']);
  });

  it('cannot arrive from the server: the host writes nothing but PATH into its own environment', () => {
    const writes = sources(src).flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/process\.env(\.\w+|\[[^\]]+\])\s*=(?!=)/g)].map(
        (m) => m[1],
      ),
    );
    expect(writes.every((key) => /PATH/.test(key as string))).toBe(true);
  });

  it('is carried from the installer’s environment into the unit', () => {
    expect(passThroughEnv({ [PLAIN_HTTP_OPT_IN]: '1' })).toEqual({ [PLAIN_HTTP_OPT_IN]: '1' });
  });
});

describe('the installer', () => {
  const run = async (argv: string[], env: NodeJS.ProcessEnv = {}) => {
    const err: string[] = [];
    const fetched: string[] = [];
    const res = await runInstaller({
      artifactDir: dir,
      env: { HOME: dir, ...env },
      argv,
      io: { out: () => {}, err: (l) => err.push(l) },
      platform: 'linux',
      arch: 'x64',
      uid: 501,
      fetchImpl: (async (url: string) => {
        fetched.push(String(url));
        return new Response('{}', { status: 404 });
      }) as unknown as typeof fetch,
    });
    return { code: res.code, err: err.join('\n'), fetched };
  };

  it('refuses a plain address on another machine, exits non-zero, and contacts nobody', async () => {
    const res = await run(['--server', 'http://192.168.1.5:3000'], { PATCH_JOIN_CODE: 'nonce' });
    expect(res.code).toBe(78);
    expect(res.err).toContain('http://192.168.1.5:3000');
    expect(res.err).toContain(`${PLAIN_HTTP_OPT_IN}=1`);
    expect(res.fetched).toEqual([]);
    expect(existsSync(join(dir, '.patch'))).toBe(false);
  });

  it('goes on to the server when the address is TLS, or the environment allows it', async () => {
    const tls = await run(['--server', 'https://patch.example.com'], {
      PATCH_JOIN_CODE: 'nonce',
    });
    expect(tls.fetched).toEqual(['https://patch.example.com/api/auth/daemon/join/progress']);
    const lan = await run(['--server', 'http://192.168.1.5:3000'], {
      ...allowed,
      PATCH_JOIN_CODE: 'nonce',
    });
    expect(lan.fetched).toEqual(['http://192.168.1.5:3000/api/auth/daemon/join/progress']);
  });
});
