// Two real servers and real host links on loopback, joined by a local relay,
// for the tests of a whole move. Nothing here touches a real Patch install, a
// launchd agent or a systemd unit: the service manager is `ServerSlot`, which
// restarts a server the way a unit with `Restart=on-failure` would.

import { createServer as netServer } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createRelayServer, type RelayServerHandle } from '@patch/relay/server';
import {
  generateUserKeypair,
  mintDaemonKey,
  mintSurfaceCredential,
  signRequest,
} from '@patch/auth';
import { addBridgeKeyToFetch, bridgeHeaders } from '@patch/wire/bridge-key';
import { WireTestClient } from '@patch/wire/test-client';
import { DEVICE_PROOF_HEADER, type ServerMoveRecord, type WireEvent } from '@patch/wire';
import { createServerLink, type ServerLink } from '../../../host/src/serverLink.js';
import { Outbox } from '../../../host/src/outbox.js';
import { InboxCursor } from '../../../host/src/inboxCursor.js';
import { ServerEndpoint } from '../../../host/src/server-move/endpoint.js';
import { createServerMove } from '../../../host/src/server-move/index.js';
import type { ServerInstaller, ServerMover } from '../../../host/src/server-move/mover.js';
import { importKeys } from '../../src/secrets-key/index.js';
import { memoryKeyStore } from '../helpers/key-store.js';
import { Registry } from '../../src/registry.js';
import { writeChannel } from '../../src/release-channel.js';
import { startServer, ServerNotStarted, MoveRefusal } from '../../src/start.js';
import type { ServerConfig } from '../../src/config.js';
import { HOST_REQUIRED } from '../helpers/host-required.js';

const silent = pino({ level: process.env['WORLD_LOG'] ?? 'silent' });

export async function until(
  pred: () => boolean | Promise<boolean>,
  ms: number,
  label: string,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`until(${label}): not within ${ms}ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = netServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

type Running = Awaited<ReturnType<typeof startServer>>;

/** One server process's place on a machine, and the service manager that keeps it there. */
export class ServerSlot {
  current: Running | null = null;
  readonly exits: number[] = [];
  /** Restart on the codes a unit with `Restart=on-failure` restarts on (not 0, not 78). */
  manager = true;
  private starting: Promise<void> | null = null;

  constructor(readonly config: ServerConfig) {}

  get base(): string {
    return `http://127.0.0.1:${this.config.port}`;
  }

  start(): Promise<void> {
    this.starting = (async () => {
      try {
        this.current = await startServer(this.config, false, (code) => this.onExit(code));
      } catch (err) {
        if (err instanceof ServerNotStarted) return;
        if (err instanceof MoveRefusal) {
          this.exits.push(78);
          this.current = null;
          return;
        }
        throw err;
      }
    })();
    return this.starting;
  }

  private onExit(code: number): void {
    this.exits.push(code);
    this.current = null;
    if (this.manager && code !== 0 && code !== 78) {
      this.starting = this.start();
    }
  }

  /** The process is gone with no goodbye: whatever was only in memory is lost. */
  async kill(): Promise<void> {
    const running = this.current;
    this.current = null;
    this.manager = false;
    running?.relay?.stop();
    await running?.app.close();
  }

  async restart(): Promise<void> {
    this.manager = true;
    await this.start();
  }

  async healthy(): Promise<boolean> {
    try {
      return (await fetch(`${this.base}/api/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
      return false;
    }
  }

  async stop(): Promise<void> {
    this.manager = false;
    await this.starting?.catch(() => undefined);
    this.current?.relay?.stop();
    await this.current?.app.close();
    this.current = null;
  }
}

/** A tree of files that exercises the copy: many small files, one over several chunks, an empty folder, a private file. */
export function seedData(dataDir: string): { files: number } {
  const put = (rel: string, body: string | Buffer, mode?: number): void => {
    const path = join(dataDir, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, body);
    if (mode !== undefined) chmodSync(path, mode);
  };
  let files = 0;
  for (let c = 0; c < 6; c++) {
    for (let i = 0; i < 12; i++) {
      put(
        `accounts/main/chats/c${c}/e${i}.json`,
        JSON.stringify({ c, i, text: 'x'.repeat(50 * i) }),
      );
      files += 1;
    }
  }
  put('accounts/main/blobs/big.bin', Buffer.alloc(48 * 1024 * 3 + 777, 9));
  put('accounts/main/private.json', '{}', 0o600);
  put('accounts/main/notes/empty.txt', '');
  put(
    'accounts.json',
    JSON.stringify({ version: 1, accounts: [{ folder: 'main', accountId: null }] }),
  );
  mkdirSync(join(dataDir, 'accounts', 'main', 'pads'), { recursive: true });
  symlinkSync(
    join(dataDir, 'accounts', 'main', 'notes'),
    join(dataDir, 'accounts', 'main', 'alias'),
  );
  return { files: files + 4 };
}

export interface HostWorld {
  id: string;
  name: string;
  link: ServerLink;
  endpoint: ServerEndpoint;
  /** Present on a host that can take a server over. */
  mover?: ServerMover;
  connects: () => number;
  stop(): Promise<void>;
}

export interface World {
  root: string;
  relay: RelayServerHandle;
  user: ReturnType<typeof generateUserKeypair>;
  old: ServerSlot;
  /** The server a move makes, once the target host starts it. */
  fresh: ServerSlot;
  downloads: string;
  hosts: HostWorld[];
  /** The old server's REST, as a signed-in surface. */
  api(
    path: string,
    init?: { method?: 'GET' | 'POST'; body?: unknown },
  ): Promise<{ status: number; body: any }>;
  /** The same on whichever server answers on `slot`. */
  apiOn(
    slot: ServerSlot,
    path: string,
    init?: { method?: 'GET' | 'POST'; body?: unknown },
  ): Promise<{ status: number; body: any }>;
  surface(slot?: ServerSlot): Promise<{
    client: WireTestClient;
    progress: ServerMoveRecord[];
    greeting: () => ServerMoveRecord | undefined;
  }>;
  addHost(opts: {
    id: string;
    name?: string;
    mover?: boolean;
    installer?: ServerInstaller;
    /** The mover's fetch: tests hold a call here to stop a move at a chosen step. */
    fetchImpl?: typeof fetch;
  }): Promise<HostWorld>;
  close(): Promise<void>;
}

export interface WorldOptions {
  /** The old server is reached by its own address, with no relay. */
  noRelay?: boolean;
  seed?: boolean;
  /** Hosts the registry knows before the server starts; `addHost` connects them. */
  hostIds?: string[];
}

/** The fetch of a process with no network: GitHub is never asked. */
const realFetch = globalThis.fetch;
export function blockGithub(): () => void {
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).includes('github')
      ? Promise.reject(new Error('no network in tests'))
      : realFetch(input, init)) as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
  };
}

export async function makeWorld(opts: WorldOptions = {}): Promise<World> {
  const unblock = blockGithub();
  const root = mkdtempSync(join(tmpdir(), 'patch-move-world-'));
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  const relayUrl = `ws://127.0.0.1:${relay.port}`;
  const user = generateUserKeypair();
  const downloads = join(root, 'downloads');
  mkdirSync(join(downloads, 'server-release'), { recursive: true });
  writeFileSync(join(downloads, 'server-release', 'patch-server.tar.gz'), 'release');
  process.env['PATCH_DOWNLOADS_DIR'] = downloads;
  process.env['PATCH_SERVICE_MANAGER'] = 'test';
  delete process.env['PATCH_PUBLIC_URL'];

  const oldData = join(root, 'old', 'data');
  mkdirSync(oldData, { recursive: true });
  writeChannel(oldData, 'off');
  const registry = Registry.load(oldData);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({ surfaceId: 'ui', surfaceKind: 'web', label: 'browser', issuedAt: 1 });
  for (const id of opts.hostIds ?? ['target', 'follower']) {
    registry.setDaemonKey({ hostId: id, publicKey: user.publicKey, issuedAt: 1 });
  }
  if (opts.seed !== false) seedData(oldData);

  const config = (dataDir: string, port: number, relayOn: boolean): ServerConfig => ({
    port,
    host: '127.0.0.1',
    internalToken: 'i'.repeat(32),
    dataDir,
    edge: {},
    ...(relayOn ? { relayUrl } : {}),
  });
  const old = new ServerSlot(config(oldData, await freePort(), opts.noRelay !== true));
  const fresh = new ServerSlot(config(join(root, 'new', 'data'), await freePort(), true));
  await old.start();
  await until(
    () => opts.noRelay === true || (old.current?.relay?.status().connected ?? false),
    5000,
    'old server on the relay',
  );

  const surfaceJwt = await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 'ui',
    surfaceKind: 'web',
    label: 'browser',
  });
  const apiOn: World['apiOn'] = async (slot, path, init = {}) => {
    const res = await fetch(`${slot.base}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${surfaceJwt}`,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const hosts: HostWorld[] = [];
  const clients: WireTestClient[] = [];

  const world: World = {
    root,
    relay,
    user,
    old,
    fresh,
    downloads,
    hosts,
    api: (path, init) => apiOn(old, path, init),
    apiOn,
    async surface(slot = old) {
      const client = new WireTestClient({
        url: `ws://127.0.0.1:${slot.config.port}/ws`,
        clientType: 'surface-web',
        auth: surfaceJwt,
      });
      const progress: ServerMoveRecord[] = [];
      client.on('server.move.progress', (e) => {
        if (e.move) progress.push(e.move);
      });
      let greeted: ServerMoveRecord | undefined;
      client.on('auth.ok', (e) => {
        greeted = e.serverMove;
      });
      await client.connect();
      clients.push(client);
      return { client, progress, greeting: () => greeted };
    },
    async addHost(h) {
      const daemonKey = await mintDaemonKey({
        userPrivateKey: user.privateKey,
        hostId: h.id,
        label: h.id,
      });
      const authHeaders = () => ({
        authorization: `Bearer ${daemonKey}`,
        [DEVICE_PROOF_HEADER]: signRequest(daemonKey, user.privateKey),
      });
      const home = join(root, 'hosts', h.id);
      mkdirSync(home, { recursive: true });
      // As a host does at boot, before anything holds on to `fetch`.
      addBridgeKeyToFetch(home);
      const endpoint = await ServerEndpoint.open({
        patchHome: home,
        http: old.base,
        ws: `ws://127.0.0.1:${old.config.port}/ws`,
        env: {},
        relay: null,
      });
      const name = h.name ?? h.id;
      let connects = 0;
      let frames: ReturnType<typeof createServerMove>['frames'] = {};
      let mover: ServerMover | undefined;
      if (h.mover === true) {
        const made = createServerMove({
          hostId: h.id,
          hostName: name,
          patchHome: home,
          authHeaders,
          endpoint,
          logger: silent,
          home: join(root, 'new'),
          ...(h.installer ? { installer: h.installer } : {}),
          ...(h.fetchImpl ? { fetchImpl: h.fetchImpl } : {}),
        });
        frames = made.frames;
        mover = made.mover;
      } else {
        // A host that only follows the server: it dials through the relay when told.
        frames = createServerMove({
          hostId: h.id,
          hostName: name,
          patchHome: home,
          authHeaders,
          endpoint,
          logger: silent,
          home: join(root, 'unused'),
          installer: {
            prepare: async () => undefined,
            importKeys: async () => undefined,
            start: async () => undefined,
          },
        }).frames;
      }
      const link = createServerLink({
        url: () => endpoint.ws(),
        daemonKey,
        dialHeaders: (url) => bridgeHeaders(url, home),
        outbox: new Outbox({ path: join(home, 'outbox.jsonl'), logger: silent }),
        inbox: new InboxCursor(join(home, 'inbox.json')),
        clientVersion: '1',
        logger: silent,
        backoffSchedule: [25, 50, 100, 200],
        onDisconnected: (d) => {
          if (process.env['WORLD_LOG']) console.log(h.id, 'dropped', JSON.stringify(d));
        },
        onAuthed: (send) => {
          connects += 1;
          send({
            type: 'host.host',
            ...HOST_REQUIRED,
            hostId: h.id,
            hostName: name,
            hostVersion: '1',
            platform: 'linux',
            arch: 'x64',
            updateAvailable: false,
            permissionModeDefault: 'default',
            permissionOverrides: 0,
            backends: [],
            components: [],
            voiceLocal: { whisper: false, parakeet: false, kokoro: false },
            voiceCatalog: {},
            autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
          } as WireEvent);
        },
        onFrame: async (event, send) => {
          const handler = (
            frames as Record<string, ((e: never, s: typeof send) => unknown) | undefined>
          )[event.type];
          await handler?.(event as never, send);
        },
      });
      link.start();
      const host: HostWorld = {
        id: h.id,
        name,
        link,
        endpoint,
        ...(mover ? { mover } : {}),
        connects: () => connects,
        stop: async () => link.close(),
      };
      hosts.push(host);
      await until(() => connects > 0, 5000, `${h.id} connected`);
      await until(() => (old.current?.app ? true : false), 1000, 'old app');
      return host;
    },
    async close() {
      for (const c of clients) await c.close().catch(() => undefined);
      for (const h of hosts) await h.stop();
      await fresh.stop();
      await old.stop();
      await relay.close();
      unblock();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return world;
}

/** A stand-in for the install step: nothing is downloaded, and "starting" is the test service manager starting `world.fresh`. */
export function fakeInstaller(
  world: World,
  hooks: { onPrepare?: () => Promise<void>; onStart?: () => Promise<void> } = {},
): ServerInstaller {
  return {
    async prepare({ home }) {
      mkdirSync(home, { recursive: true });
      await hooks.onPrepare?.();
    },
    // The real import, into the test key store under the folder the copy becomes (`data.partial` → `data`).
    async importKeys({ home, dataDir, keys }) {
      importKeys(dataDir, join(home, 'keys'), keys, ({ accountDir }) =>
        memoryKeyStore(accountDir.replace('data.partial', 'data')),
      );
    },
    async start() {
      await hooks.onStart?.();
      await world.fresh.restart();
      await until(() => world.fresh.healthy(), 10_000, 'new server answering');
    },
  };
}

/** A gate a test holds closed to keep a move at one step. */
export function gate(): { wait: () => Promise<void>; open: () => void; reached: () => boolean } {
  let release!: () => void;
  const closed = new Promise<void>((r) => (release = r));
  let hit = false;
  return {
    wait: async () => {
      hit = true;
      await closed;
    },
    open: release,
    reached: () => hit,
  };
}

/** The real fetch, with the calls whose path matches held at `g`. */
export function holdingFetch(match: string, g: ReturnType<typeof gate>): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).includes(match)) await g.wait();
    return fetch(input, init);
  }) as typeof fetch;
}
