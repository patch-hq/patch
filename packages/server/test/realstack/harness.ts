// Real-stack harness: the real Patch server and a real host as SEPARATE OS
// processes, with a scripted fake `claude` as the host's provider. Unlike
// ../e2e/harness.ts (which runs both in this process), a server or host here
// can be SIGKILLed, SIGSTOPped or restarted, and a turn's runner process can be
// killed on its own — the things a restart actually does.
//
// Layout (all under packages/server/test/realstack/.run/<id>/, never /tmp):
//   server/   the server's data dir          host/  the host's ~/.patch
//   home/     the host's $HOME               claude/ provider transcript root
//   folder/   the chats' project folder      fake/  fake-claude's control dir
//
// The host dials the server THROUGH `LinkProxy`, a frame-aware WebSocket relay
// owned by the test. It exists to hold back chosen server→host frames (the
// outbox ack) so a kill can land between "host wrote it" and "server acked it".
// Surfaces connect straight to the server.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import {
  createServer as createHttp,
  request as httpRequest,
  type Server as HttpServer,
} from 'node:http';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { generateUserKeypair, mintDaemonKey, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { EVENT_SCHEMAS, type WireEvent } from '@patch/wire';
import { Registry } from '../../src/registry.js';
import { chatToken } from '../../../host/src/control/caller.js';
import { chatTokenSecret } from '../../../host/src/localKey.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
// Short on purpose: the host's turn runners listen on unix sockets inside the
// host's data dir, and macOS caps a socket path at ~100 bytes — the worktree path
// alone is longer. /tmp is on the main disk here, not a RAM disk.
export const RUN_ROOT = process.env['REALSTACK_ROOT'] ?? '/tmp/prs';
export const FAKE_CLAUDE = join(here, 'fake-claude.mjs');
export const SURFACE_IDS = ['api', 's1', 's2'];
const TOKEN = 'realstack-internal-token-0123456789';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function until<T>(
  what: string,
  timeoutMs: number,
  probe: () => T | undefined | false | Promise<T | undefined | false>,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out after ${timeoutMs}ms: ${what}`);
    await sleep(50);
  }
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => res(port));
    });
  });
}

/** Resolve the tsx loader the way the host's own tests do. */
async function tsxLoader(): Promise<string> {
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  return pathToFileURL(createRequire(join(repo, 'packages/host/package.json')).resolve('tsx')).href;
}

// ---------------------------------------------------------------- link proxy

/** A WebSocket relay between host and server that can hold frames or cut the link. */
export class LinkProxy {
  private wss?: WebSocketServer;
  private http?: HttpServer;
  private pairs = new Set<{ down: WebSocket; up: WebSocket }>();
  /** server→host frame types being held back (never delivered while held). */
  private hold = new Set<string>();
  readonly held: string[] = [];
  /** every frame type that crossed, for evidence. */
  readonly seen: Array<{ dir: 'up' | 'down'; type: string; at: number }> = [];
  port = 0;

  constructor(private readonly upstream: () => string) {}

  async start(): Promise<void> {
    this.port = await freePort();
    this.http = createHttp();
    this.wss = new WebSocketServer({ server: this.http });
    this.wss.on('connection', (down, req) => {
      // Transparent to liveness: the server's ping must reach the host and only the
      // host's pong may answer it, or a frozen host would look alive through us.
      const up = new WebSocket(`${this.upstream()}${req.url ?? '/'}`, { autoPong: false });
      up.on('ping', (d) => {
        if (down.readyState === WebSocket.OPEN) down.ping(d);
      });
      down.on('pong', (d) => {
        if (up.readyState === WebSocket.OPEN) up.pong(d);
      });
      const pair = { down, up };
      this.pairs.add(pair);
      const queued: Array<{ d: WebSocket.RawData; bin: boolean }> = [];
      up.on('open', () => {
        for (const q of queued) up.send(q.d, { binary: q.bin });
        queued.length = 0;
      });
      down.on('message', (d, bin) => {
        this.note('up', d, bin);
        if (up.readyState === WebSocket.OPEN) up.send(d, { binary: bin });
        else queued.push({ d, bin });
      });
      up.on('message', (d, bin) => {
        const type = this.note('down', d, bin);
        if (type !== undefined && this.hold.has(type)) {
          this.held.push(type);
          return;
        }
        if (down.readyState === WebSocket.OPEN) down.send(d, { binary: bin });
      });
      const end = (): void => {
        this.pairs.delete(pair);
        down.close();
        up.close();
      };
      down.on('close', end);
      up.on('close', end);
      down.on('error', () => undefined);
      up.on('error', () => undefined);
    });
    await new Promise<void>((r) => this.http!.listen(this.port, '127.0.0.1', r));
  }

  private note(dir: 'up' | 'down', d: WebSocket.RawData, bin: boolean): string | undefined {
    try {
      const text = Buffer.isBuffer(d) ? d.toString('utf8') : String(d);
      const type = (JSON.parse(text) as { type?: string }).type;
      if (type !== undefined) this.seen.push({ dir, type, at: Date.now() });
      return type;
    } catch {
      void bin;
      return undefined;
    }
  }

  holdFromServer(type: string): void {
    this.hold.add(type);
  }
  releaseHeld(): void {
    this.hold.clear();
  }
  count(dir: 'up' | 'down', type: string): number {
    return this.seen.filter((s) => s.dir === dir && s.type === type).length;
  }
  /** Close every relayed link (the host sees a closed socket). */
  cut(): void {
    for (const p of this.pairs) {
      p.down.terminate();
      p.up.terminate();
    }
  }
  async stop(): Promise<void> {
    this.cut();
    this.wss?.close();
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
  }
}

// ------------------------------------------------------------------ processes

class Proc {
  child?: ChildProcess;
  exited = false;
  constructor(
    readonly name: string,
    private readonly logFile: string,
    private readonly cmd: () => Promise<{
      args: string[];
      env: Record<string, string>;
      cwd: string;
    }>,
  ) {}
  get pid(): number | undefined {
    return this.child?.pid;
  }
  get alive(): boolean {
    return this.child !== undefined && !this.exited;
  }
  async start(): Promise<void> {
    if (this.alive) throw new Error(`${this.name} already running`);
    const { args, env, cwd } = await this.cmd();
    appendFileSync(this.logFile, `\n--- ${this.name} start ${new Date().toISOString()} ---\n`);
    const log = (b: Buffer | string): void => {
      if (existsSync(this.logFile)) appendFileSync(this.logFile, b);
    };
    const out = (b: Buffer): void => log(b);
    this.exited = false;
    const c = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    c.stdout?.on('data', out);
    c.stderr?.on('data', out);
    c.on('exit', (code, sig) => {
      if (this.child === c) this.exited = true;
      log(`--- ${this.name} exit code=${code} signal=${sig} ---\n`);
    });
    this.child = c;
  }
  private async gone(timeoutMs: number): Promise<void> {
    const c = this.child;
    if (!c || this.exited) return;
    await until(`${this.name} to exit`, timeoutMs, () => this.exited);
  }
  async kill(): Promise<void> {
    this.child?.kill('SIGKILL');
    await this.gone(10_000);
  }
  /** SIGTERM: the host announces `host.restarting` and leaves its turns running. */
  async terminate(timeoutMs = 20_000): Promise<void> {
    this.child?.kill('SIGTERM');
    await this.gone(timeoutMs);
  }
  stop(): void {
    this.child?.kill('SIGCONT');
    this.child?.kill('SIGKILL');
  }
  pause(): void {
    this.child?.kill('SIGSTOP');
  }
  resume(): void {
    this.child?.kill('SIGCONT');
  }
}

// -------------------------------------------------------------------- surface

type Page = { entries: Array<Record<string, unknown>>; through: number };

/** A surface: a WebSocket client that survives the server being killed. */
export class Surface {
  /** Every frame received, across reconnects. */
  readonly events: WireEvent[] = [];
  private client?: WireTestClient;
  constructor(
    private readonly wsUrl: () => string,
    private readonly jwt: string,
    readonly id: string,
  ) {}

  get connected(): boolean {
    return this.client !== undefined;
  }

  async connect(): Promise<void> {
    const client = new WireTestClient({
      url: `${this.wsUrl()}/ws`,
      clientType: 'surface-web',
      auth: this.jwt,
    });
    // Every event type, so nothing the surface was told is missed.
    let authed = false;
    for (const t of Object.keys(EVENT_SCHEMAS)) {
      client.on(
        t as never,
        ((e: WireEvent) => {
          if (e.type === 'auth.ok') authed = true;
          this.events.push(e);
        }) as never,
      );
    }
    client.onClose(() => {
      if (this.client === client) this.client = undefined;
    });
    client.onError(() => undefined);
    await client.connect();
    this.client = client;
    await until('auth.ok', 10_000, () => authed);
  }

  /** Reconnect until the server answers (it may be restarting). */
  async reconnect(timeoutMs = 30_000): Promise<void> {
    this.client = undefined;
    await until('surface to reconnect', timeoutMs, async () => {
      try {
        await this.connect();
        return true;
      } catch {
        this.client = undefined;
        return undefined;
      }
    });
  }

  private need(): WireTestClient {
    if (!this.client) throw new Error(`surface ${this.id} is not connected`);
    return this.client;
  }

  async close(): Promise<void> {
    const c = this.client;
    this.client = undefined;
    await c?.close().catch(() => undefined);
  }

  follow(chatId: string): void {
    this.need().send({ type: 'chat.focus_change', chatId } as WireEvent);
  }
  /** Inputs sent and not yet seen echoed into the record; a real surface resends these (spec/12). */
  private pending = new Map<string, { chatId: string; message: string }>();
  send(chatId: string, message: string, localId: string): void {
    this.pending.set(localId, { chatId, message });
    this.need().sendInput({ chatId, message, localId });
  }
  /** Send any wire frame as is. */
  raw(event: WireEvent): void {
    this.need().send(event);
  }
  /** What a surface does after a reconnect: send again, same `localId`, whatever it has no echo for. */
  resendPending(): string[] {
    const echoed = new Set(
      this.events
        .filter((e) => e.type === 'chat.message')
        .map((e) => (e as { localId?: string }).localId)
        .filter((x): x is string => x !== undefined),
    );
    const sent: string[] = [];
    for (const [localId, p] of this.pending) {
      if (echoed.has(localId)) continue;
      this.need().sendInput({ chatId: p.chatId, message: p.message, localId });
      sent.push(localId);
    }
    return sent;
  }
  pressContinue(chatId: string): void {
    this.need().send({ type: 'chat.continue_request', chatId });
  }
  /** The newest status the server sent for a chat. */
  status(chatId: string): string | undefined {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i] as {
        type: string;
        chatId?: string;
        chatStatus?: { state?: string };
      };
      if (e.type === 'chat.state' && e.chatId === chatId && e.chatStatus?.state) {
        return e.chatStatus.state;
      }
    }
    return undefined;
  }
  /** The status run of every chat this surface heard about. */
  statusRuns(): Record<string, string[]> {
    const ids = new Set(
      this.events
        .filter((e) => e.type === 'chat.state')
        .map((e) => (e as { chatId: string }).chatId),
    );
    return Object.fromEntries([...ids].map((id) => [id.slice(-6), this.statusRun(id)]));
  }
  /** Every status the server sent for a chat, repeats collapsed. */
  statusRun(chatId: string): string[] {
    return this.events
      .filter((e) => e.type === 'chat.state' && (e as { chatId?: string }).chatId === chatId)
      .map((e) => (e as { chatStatus?: { state?: string } }).chatStatus?.state ?? '?')
      .filter((s, i, all) => i === 0 || all[i - 1] !== s);
  }
  /** Every frame of one type the surface was sent, oldest first. */
  frames<T extends WireEvent['type']>(
    type: T,
    chatId?: string,
  ): Array<Extract<WireEvent, { type: T }>> {
    return this.events.filter(
      (e) =>
        e.type === type && (chatId === undefined || (e as { chatId?: string }).chatId === chatId),
    ) as Array<Extract<WireEvent, { type: T }>>;
  }
  /** The chat's whole record as the server holds it, read through the surface. */
  async history(chatId: string): Promise<Page> {
    const c = this.need();
    const entries: Array<Record<string, unknown>> = [];
    let before: number | undefined;
    let through = -1;
    for (let guard = 0; guard < 100; guard++) {
      let rid = '';
      const done = c.waitFor(
        'chat.history',
        (e) => e.requestId === rid && e.chatId === chatId,
        10_000,
      );
      rid = c.history(chatId, { limit: 500, ...(before !== undefined ? { before } : {}) });
      const page = (await done) as unknown as {
        entries: Array<Record<string, unknown>>;
        more: boolean;
        through: number;
      };
      through = Math.max(through, page.through);
      entries.unshift(...page.entries);
      if (!page.more || page.entries.length === 0) break;
      const first = page.entries[0] as { seq?: number };
      if (first.seq === undefined) break;
      before = first.seq;
    }
    return { entries, through };
  }
}

// ---------------------------------------------------------------------- stack

export interface StackOptions {
  /** A short name for the run directory. */
  name: string;
  /** Seconds the host waits etc. — reserved. */
  hostEnv?: Record<string, string>;
}

export interface Received {
  pid: number;
  ppid: number;
  resume?: string;
  /** A call that keeps no session: the host's own small jobs (a chat's name, a label), not a conversation. */
  oneShot: boolean;
  text: string;
  at: number;
}

export class RealStack {
  readonly dir: string;
  readonly serverData: string;
  private readonly keyDir: string;
  readonly hostHome: string;
  readonly fakeDir: string;
  readonly folder: string;
  readonly hostId = 'realstack-host';
  serverPort = 0;
  readonly proxy: LinkProxy;
  private server!: Proc;
  private host!: Proc;
  private user = generateUserKeypair();
  private surfaces: Surface[] = [];
  private serverLog: string;
  private hostLog: string;
  private socketPath = join(
    tmpdir(),
    `rs-${process.pid}-${Math.random().toString(36).slice(2, 8)}.sock`,
  );
  private ready = false;

  constructor(private readonly opts: StackOptions) {
    this.dir = join(RUN_ROOT, `${opts.name.slice(0, 8)}${Math.random().toString(36).slice(2, 6)}`);
    this.serverData = join(this.dir, 'server');
    this.keyDir = join(this.dir, 'keys');
    this.hostHome = join(this.dir, 'host');
    this.fakeDir = join(this.dir, 'fake');
    mkdirSync(this.serverData, { recursive: true });
    mkdirSync(this.hostHome, { recursive: true });
    mkdirSync(this.fakeDir, { recursive: true });
    mkdirSync(this.keyDir, { recursive: true, mode: 0o700 });
    // The registry seeded in this process and the server must find the same keys.
    process.env['PATCH_KEY_DIR'] = this.keyDir;
    mkdirSync(join(this.dir, 'home'), { recursive: true });
    mkdirSync(join(this.dir, 'claude'), { recursive: true });
    mkdirSync(join(this.dir, 'folder'), { recursive: true });
    this.folder = realpathSync(join(this.dir, 'folder'));
    this.serverLog = join(this.dir, 'server.log');
    this.hostLog = join(this.dir, 'host.log');
    this.proxy = new LinkProxy(() => `ws://127.0.0.1:${this.serverPort}`);
  }

  get serverHttp(): string {
    return `http://127.0.0.1:${this.serverPort}`;
  }
  get serverPid(): number | undefined {
    return this.server.pid;
  }
  get hostPid(): number | undefined {
    return this.host.pid;
  }

  async start(): Promise<void> {
    this.serverPort = await freePort();
    await this.proxy.start();
    // Seed the server's account, host key and surface before it boots.
    const registry = Registry.load(this.serverData);
    registry.bootstrapAccount({ keypair: this.user });
    registry.setDaemonKey({
      hostId: this.hostId,
      publicKey: this.user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    for (const id of SURFACE_IDS) {
      registry.upsertSurface({
        surfaceId: id,
        surfaceKind: 'web',
        label: `realstack-${id}`,
        issuedAt: Math.floor(Date.now() / 1000),
      });
      this.jwts.set(
        id,
        await mintSurfaceCredential({
          userPrivateKey: this.user.privateKey,
          surfaceId: id,
          surfaceKind: 'web',
          label: `realstack-${id}`,
        }),
      );
    }
    const key = await mintDaemonKey({
      userPrivateKey: this.user.privateKey,
      hostId: this.hostId,
      label: 'realstack',
    });
    writeFileSync(join(this.hostHome, 'host.key'), key, { mode: 0o600 });
    const loader = await tsxLoader();
    if (process.platform === 'darwin') makeLoginKeychain(join(this.dir, 'home'));

    this.server = new Proc('server', this.serverLog, async () => ({
      cwd: join(repo, 'packages/server'),
      args: ['--import', loader, join(repo, 'packages/server/src/index.ts')],
      env: {
        ...cleanEnv(),
        PORT: String(this.serverPort),
        HOST: '127.0.0.1',
        PATCH_DATA_DIR: this.serverData,
        PATCH_KEY_DIR: this.keyDir,
        PATCH_INTERNAL_TOKEN: TOKEN,
        HOME: join(this.dir, 'home'),
      },
    }));
    this.host = new Proc('host', this.hostLog, async () => ({
      cwd: join(repo, 'packages/host'),
      args: ['--import', loader, join(repo, 'packages/host/src/index.ts')],
      env: {
        ...cleanEnv(),
        HOME: join(this.dir, 'home'),
        PATCH_HOME: this.hostHome,
        // unix socket paths are capped at ~100 bytes on macOS: the data dir is too deep
        PATCH_HOST_SOCKET: this.socketPath,
        CLAUDE_CODE_OAUTH_TOKEN: 'realstack-fake-oauth-token',
        PATCH_SERVER_WS_URL: `ws://127.0.0.1:${this.proxy.port}/ws`,
        PATCH_SERVER_URL: this.serverHttp,
        PATCH_INTERNAL_TOKEN: TOKEN,
        SDK_BACKEND: 'real',
        CLAUDE_CODE_PATH: FAKE_CLAUDE,
        PATCH_FAKE_DIR: this.fakeDir,
        PATCH_CLAUDE_PROJECTS_ROOT: join(this.dir, 'claude', 'projects'),
        VAD_BACKEND: 'mock',
        PATCH_HOST_NAME: 'realstack',
        ...this.opts.hostEnv,
      },
    }));
    await this.server.start();
    await this.waitServer();
    await this.host.start();
    await this.waitHostOnline();
    this.ready = true;
  }

  // -- waiting
  private async waitServer(): Promise<void> {
    await until('server to answer', 150_000, async () => {
      if (this.server.exited) throw new Error(`server exited at boot — see ${this.serverLog}`);
      try {
        const r = await fetch(`${this.serverHttp}/api/healthz`);
        return r.ok;
      } catch {
        return false;
      }
    });
  }
  async waitHostOnline(timeoutMs = 150_000): Promise<void> {
    await until('host online', timeoutMs, async () => {
      if (this.host.exited) throw new Error(`host exited — see ${this.hostLog}`);
      return (await this.hostLinkState()) === 'online';
    });
  }
  async hostLinkState(): Promise<string | undefined> {
    const jwt = await this.mintJwt('api');
    try {
      const r = await fetch(`${this.serverHttp}/api/hosts`, {
        headers: { authorization: `Bearer ${jwt}` },
      });
      if (!r.ok) return undefined;
      const body = (await r.json()) as {
        hosts?: Array<{ hostId: string; status?: string; online?: boolean }>;
      };
      const h = body.hosts?.find((x) => x.hostId === this.hostId);
      if (!h) return undefined;
      return h.status ?? (h.online ? 'online' : 'offline');
    } catch {
      return undefined;
    }
  }

  // -- surfaces and HTTP
  private jwts = new Map<string, string>();
  async mintJwt(surfaceId: string): Promise<string> {
    const have = this.jwts.get(surfaceId);
    if (have) return have;
    // The registry file is the server's own, written before it boots, so every
    // surface a test will use is registered up front (SURFACE_IDS).
    throw new Error(`surface ${surfaceId} was not registered before the server started`);
  }

  async surface(id: string): Promise<Surface> {
    const jwt = await this.mintJwt(id);
    const s = new Surface(() => `ws://127.0.0.1:${this.serverPort}`, jwt, id);
    await s.connect();
    this.surfaces.push(s);
    return s;
  }

  async api<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const jwt = await this.mintJwt('api');
    const r = await fetch(`${this.serverHttp}${path}`, {
      method,
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  /** An HTTP request as one of the registered surfaces (a phone or page asking for itself). */
  async apiAs<T = unknown>(
    surfaceId: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const jwt = await this.mintJwt(surfaceId);
    const r = await fetch(`${this.serverHttp}${path}`, {
      method,
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  async spawnChat(): Promise<string> {
    const r = await this.api<{ chatId: string }>('POST', '/api/chats', {
      hostId: this.hostId,
      folder: this.folder,
    });
    if (r.status !== 202) throw new Error(`spawn chat: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.chatId;
  }

  // -- faults
  killServer(): Promise<void> {
    return this.server.kill();
  }
  async startServer(): Promise<void> {
    await this.server.start();
    await this.waitServer();
  }
  async restartServerHard(): Promise<void> {
    await this.killServer();
    await this.startServer();
  }
  killHost(): Promise<void> {
    return this.host.kill();
  }
  /** What a self-update does: the host announces a restart and goes, its turns carry on. */
  async restartHostGraceful(): Promise<void> {
    await this.host.terminate();
    await this.host.start();
    await this.waitHostOnline();
  }
  async stopHostGraceful(): Promise<void> {
    await this.host.terminate();
  }
  async startHost(): Promise<void> {
    await this.host.start();
    await this.waitHostOnline();
  }
  /** SIGSTOP the host: its socket stays open and it says nothing, like a shut laptop lid. */
  freezeHost(): void {
    this.host.pause();
  }
  thawHost(): void {
    this.host.resume();
  }
  /** Pids of turn runner processes (children outliving the host), by command line. */
  async runnerPids(): Promise<number[]> {
    return pidsMatching('turn-runner', this.hostHome);
  }
  /** Pids of processes of this run (their environment names the run dir) whose command contains `needle`. */
  processes(needle: string): Promise<number[]> {
    return pidsMatching(needle, this.dir);
  }
  async fakeProviderPids(): Promise<number[]> {
    return pidsMatching('fake-claude.mjs', this.fakeDir);
  }
  /** Kill only the turn's runner and its provider: the turn dies, the host does not. */
  async killTurnProcesses(): Promise<void> {
    for (const pid of [...(await this.runnerPids()), ...(await this.fakeProviderPids())]) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }

  /** The next `count` prompts end the provider's process before it has taken the message. */
  dieBeforeAck(count: number): void {
    writeFileSync(join(this.fakeDir, 'fault-die-before-ack'), String(count));
  }

  /** The next `count` prompts end in a transient provider error (overloaded). */
  failNextPrompts(count: number): void {
    writeFileSync(join(this.fakeDir, 'fault-error'), String(count));
  }
  /**
   * Every prompt ends in a stated usage limit (a `rate_limit_event`, as Claude
   * Code sends it) resetting `resetInSeconds` ahead, until `releaseLimit()`.
   */
  hitLimit(resetInSeconds = 30): void {
    writeFileSync(join(this.fakeDir, 'fault-limit'), String(resetInSeconds));
  }
  releaseLimit(): void {
    rmSync(join(this.fakeDir, 'fault-limit'), { force: true });
  }
  /** A resume of any earlier session now fails as if the provider no longer has it. */
  sessionGone(on = true): void {
    const f = join(this.fakeDir, 'fault-session-gone');
    if (on) writeFileSync(f, '');
    else rmSync(f, { force: true });
  }

  /** Release a `[hold:<name>]` turn. */
  release(name: string): void {
    writeFileSync(join(this.fakeDir, `release-${name}`), '');
  }
  /** What the fake provider actually received of the conversations, in order. */
  received(): Received[] {
    const f = join(this.fakeDir, 'received.jsonl');
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Received)
      .filter((r) => !r.oneShot);
  }

  /** Setting a server account setting. */
  async setSetting(patch: Record<string, unknown>): Promise<void> {
    const r = await this.api('PATCH', '/api/settings/shared', patch);
    if (r.status >= 300)
      throw new Error(`setting ${JSON.stringify(patch)}: ${r.status} ${JSON.stringify(r.body)}`);
  }

  /** Lines of a process log matching `re`, trimmed, for evidence. */
  logGrep(which: 'server' | 'host', re: RegExp, max = 6): string[] {
    const f = which === 'server' ? this.serverLog : this.hostLog;
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => re.test(l))
      .slice(-max)
      .map((l) => l.replace(/"hostname":"[^"]*",?/, '').slice(0, 300));
  }

  /** A request to the host's own control socket, as the tools of one chat's turn make it. */
  hostControl<T = unknown>(
    chatId: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const key = chatToken(chatTokenSecret(this.hostHome), chatId);
    return new Promise((resolveP, reject) => {
      const req = httpRequest(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers: {
            authorization: `Bearer ${key}`,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
        },
        (res) => {
          let text = '';
          res.on('data', (d) => (text += d));
          res.on('end', () => {
            let parsed: unknown = text;
            try {
              parsed = text ? JSON.parse(text) : undefined;
            } catch {
              // plain text answer
            }
            resolveP({ status: res.statusCode ?? 0, body: parsed as T });
          });
        },
      );
      req.on('error', reject);
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  }

  /** The server's persisted held messages (messages waiting for an offline host). */
  heldInputFile(): string | undefined {
    const find = (d: string): string | undefined => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, e.name);
        if (e.isDirectory()) {
          const r = find(full);
          if (r) return r;
        } else if (e.name === 'server-queue.json') return full;
      }
      return undefined;
    };
    return find(this.serverData);
  }

  logTail(which: 'server' | 'host', lines = 40): string {
    const f = which === 'server' ? this.serverLog : this.hostLog;
    if (!existsSync(f)) return '';
    return readFileSync(f, 'utf8').split('\n').slice(-lines).join('\n');
  }

  /** Every surface this run opened, for evidence. */
  get openedSurfaces(): readonly Surface[] {
    return this.surfaces;
  }

  async stop(): Promise<void> {
    for (const s of this.surfaces) await s.close();
    this.host?.stop();
    this.server?.stop();
    for (const pid of [...(await this.runnerPids()), ...(await this.fakeProviderPids())]) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // gone
      }
    }
    await this.proxy.stop();
    if (!process.env['REALSTACK_KEEP']) rmSync(this.dir, { recursive: true, force: true });
    void this.ready;
  }
}

/**
 * The server keeps its secrets key in the login Keychain of `$HOME`. A home with
 * none makes `security` wait forever on a dialog, so the test home gets its own.
 */
function makeLoginKeychain(home: string): void {
  const dir = join(home, 'Library', 'Keychains');
  mkdirSync(dir, { recursive: true });
  execFileSync('security', ['create-keychain', '-p', '', join(dir, 'login.keychain-db')], {
    env: { ...process.env, HOME: home },
  });
}

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('PATCH_') && !k.startsWith('VITEST')) env[k] = v;
  }
  return env;
}

/** Every process's pid with its command line and environment. macOS `ps` prints both only as `-E`; Linux only as `e`. */
function processList(): string {
  const args =
    process.platform === 'darwin'
      ? ['-axo', 'pid=,command=', '-E']
      : ['axeww', '-o', 'pid=,command='];
  return execFileSync('ps', args, { encoding: 'utf8', maxBuffer: 64 << 20 });
}

async function pidsMatching(needle: string, mustAlsoContain: string): Promise<number[]> {
  const pids: number[] = [];
  for (const line of processList().split('\n')) {
    if (!line.includes(needle) || !line.includes(mustAlsoContain)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid !== process.pid) pids.push(pid);
  }
  return pids;
}

/** `role: content` of each message in a record, for evidence and counting. */
export function messages(entries: Array<Record<string, unknown>>): string[] {
  return entries
    .filter((e) => e['type'] === 'chat.message')
    .map((e) => `${String(e['role'])}: ${String(e['content'])}`);
}

/** Entries of any type whose JSON mentions `needle` (case-insensitive). */
export function mentioning(entries: Array<Record<string, unknown>>, needle: RegExp): string[] {
  return entries
    .filter((e) => e['type'] !== 'chat.message' || e['role'] !== 'assistant')
    .map((e) => JSON.stringify(e))
    .filter((j) => needle.test(j));
}

/** Start a turn the provider holds open until `st.release(hold)`, and wait until the provider has it. */
export async function startHeldTurn(
  st: RealStack,
  s: Surface,
  chat: string,
  hold: string,
  localId: string,
): Promise<void> {
  const message = `[hold:${hold}] busy`;
  s.send(chat, message, localId);
  await until(`the provider to hold ${hold}`, 30_000, () =>
    st.received().some((r) => r.text.includes(message)),
  );
}

/** Wait for the server to report `state` for a chat, on this surface. */
export async function waitStatus(
  s: Surface,
  chat: string,
  state: string | string[],
  ms = 30_000,
): Promise<void> {
  const want = Array.isArray(state) ? state : [state];
  await until(
    `chat ${chat.slice(-6)} to read ${want.join('|')} (last: ${String(s.status(chat))}, run: ${s.statusRun(chat).join('>')})`,
    ms,
    () => {
      const cur = s.status(chat);
      return cur !== undefined && want.includes(cur);
    },
  );
}

/** How many times `text` is a user message in the record. */
export function userCount(entries: Array<Record<string, unknown>>, text: string): number {
  return entries.filter(
    (e) => e['type'] === 'chat.message' && e['role'] === 'user' && e['content'] === text,
  ).length;
}

/** Send a message and wait for its answer to be in the record and the chat to read idle again. */
export async function sendAndSettle(
  s: Surface,
  chat: string,
  message: string,
  localId: string,
  ms = 45_000,
): Promise<void> {
  s.send(chat, message, localId);
  await until(`the answer to "${message}"`, ms, () =>
    s.frames('chat.message', chat).some((m) => m.content === `reply: ${message}`),
  );
  await waitStatus(s, chat, 'idle', ms);
}
