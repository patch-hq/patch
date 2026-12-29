// One MCP server process per host, shared by every chat that wants it.
//
// A chat used to start its own copy of every enabled MCP server (a headless
// Chromium for `playwright`, another for `chrome-devtools`, ...), so a host
// running many chats was starting dozens of heavy children and the load starved
// the host's own heartbeat. Now each distinct server (command, args, env, cwd)
// is spawned once, lazily, and chats reach it through a streamable-HTTP endpoint
// the host serves on a Unix socket in a folder only its user can open. The chat
// sees an ordinary `stdio` MCP server: a forwarder (`mcpPoolProxy.ts`), since no
// agent dials a socket itself. There is no port to take first. A server's id is
// what lets a caller reach it: it cannot be worked out from the server, and only
// the forwarders of the chats given that server hold it, in their environment.
//
// How it works: one upstream MCP `Client` per shared server talks to the stdio
// child. Every chat that connects gets its own MCP session on our HTTP server
// (a low-level `Server` + `StreamableHTTPServerTransport`) whose requests are
// forwarded to that one client. The upstream is connected on demand and stopped
// after it has been idle for a while; the next request starts it again.
//
// A host restart is invisible to a running chat. The chat keeps the command it
// was given when it started, so the servers behind it are persisted in
// `stateFile`, the socket's path does not change, and the pool holds no per-chat
// MCP session: each request is self-contained, so there is nothing in memory for
// a restart to lose.
//
// There is no fallback: if the child cannot start, the request that needed it
// gets an HTTP 502 and the chat's MCP status shows the server as failed.
//
// A start that fails is the pool's to remember, not each chat's: every chat
// retries its failed servers (`mcpSupervisor.ts`), so a pool that started a
// child for each of those retries would run a broken server once per chat per
// minute. So a failed start is kept against the command, whatever folder asked;
// requests are refused with it until a retry is due, and each failure in a row
// doubles the wait. Starts of one command wait their turn, so folders asking at
// once see the first one's failure instead of each starting their own.
//
// A shared server is shared state: two chats driving the same `playwright`
// see the same browser. That is the cost of sharing, and the reason a server
// with different env or cwd is a separate instance.

import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { resolveMcpSpec } from './mcpClient.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type ServerCapabilities,
} from '@modelcontextprotocol/sdk/types.js';
import { hostMark } from './localKey.js';
import { listenOnSocket } from './localSocket.js';
import { POOL_ID_ENV } from './mcpPoolProxy.js';

export interface SharedMcpSpec {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The stdio server a chat starts to reach a shared one. */
export interface SharedMcpEntry {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface SharedMcpOptions {
  /** The Unix socket the pool listens on (`localSocketPath`). */
  socketPath: string;
  /** How the forwarder is run (`resolveChild('mcp-pool-proxy')`). */
  proxy: { command: string; args: string[] };
  /** What the ids are made with; the same after a restart, so a forwarder's still works. */
  secret: Buffer;
  /** Stop an upstream child after this long with no request (ms). */
  idleMs?: number;
  /**
   * Where the endpoint and the servers behind it are remembered across host
   * restarts. Without it the pool is ephemeral (tests).
   */
  stateFile?: string;
  /** Per-call limit upstream, ms. */
  toolTimeoutMs?: number;
  /** Longest a child is given to answer its first request, ms. */
  startTimeoutMs?: number;
  /** Wait after a first failed start, ms; doubled for each failure in a row up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  /** A server failed to start after working (or never having been tried): told once per run of failures. */
  onFailed?: (name: string, message: string) => void;
  log?: (line: string) => void;
}

interface Upstream {
  client: Client;
  capabilities: ServerCapabilities;
  instructions: string | undefined;
}

/** Failed starts in a row of one command, and when it may be started again. */
interface Failure {
  count: number;
  retryAt: number;
  error: string;
}

/** What survives a restart: enough to answer a chat started earlier. */
interface PersistedState {
  /** An account's server is written as its stand-in. What an earlier version wrote is dropped: a chat has its servers again with its next process. */
  v: 3;
  servers: StoredServer[];
}

interface StoredServer {
  spec: SharedMcpSpec;
  cwd: string | null;
}

const commandKey = (spec: SharedMcpSpec): string =>
  JSON.stringify([spec.command, spec.args, spec.env]);

class Shared {
  upstream: Promise<Upstream> | undefined;
  lastUsed = Date.now();
  /** No chat of its folder is given it any more, so nothing is served under its id. */
  withdrawn = false;
  /** POST requests being served: an upstream is never stopped under one. */
  inflight = 0;
  constructor(
    readonly spec: SharedMcpSpec,
    readonly cwd: string | undefined,
  ) {}
}

export class SharedMcpPool {
  private readonly idleMs: number;
  private readonly stateFile: string | undefined;
  private readonly toolTimeoutMs: number;
  private readonly startTimeoutMs: number;
  private readonly retryMs: number;
  private readonly maxRetryMs: number;
  private readonly onFailed: (name: string, message: string) => void;
  private readonly log: (line: string) => void;
  /** By `commandKey`. */
  private readonly failures = new Map<string, Failure>();
  /** The latest start of each command, by `commandKey`. */
  private readonly starting = new Map<string, Promise<Upstream>>();
  private readonly socketPath: string;
  private readonly proxy: SharedMcpOptions['proxy'];
  private readonly secret: Buffer;
  /** By id. */
  private readonly shared = new Map<string, Shared>();
  private http: HttpServer | undefined;
  private listening: Promise<void> | undefined;
  private ready = false;
  private sweep: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(opts: SharedMcpOptions) {
    this.socketPath = opts.socketPath;
    this.proxy = opts.proxy;
    this.secret = opts.secret;
    this.idleMs = opts.idleMs ?? 30 * 60_000;
    this.stateFile = opts.stateFile;
    this.toolTimeoutMs = opts.toolTimeoutMs ?? 3_660_000;
    this.startTimeoutMs = opts.startTimeoutMs ?? 120_000;
    this.retryMs = opts.retryMs ?? 60_000;
    this.maxRetryMs = opts.maxRetryMs ?? 6 * 3_600_000;
    this.onFailed = opts.onFailed ?? (() => undefined);
    this.log = opts.log ?? ((l) => console.warn(l));
    this.restore();
  }

  /**
   * The server a chat starts to reach this one. Synchronous: nothing is spawned
   * here, the child starts when the chat first connects. `listen()` must have
   * resolved.
   */
  entryFor(spec: SharedMcpSpec, cwd?: string): SharedMcpEntry {
    if (!this.ready) throw new Error('shared MCP pool is not listening: call listen() first');
    const id = this.idOf(spec, cwd);
    const known = this.shared.get(id);
    if (known) known.withdrawn = false;
    else {
      this.shared.set(id, new Shared(spec, cwd));
      this.persist();
    }
    return {
      name: spec.name,
      command: this.proxy.command,
      args: [...this.proxy.args, this.socketPath],
      env: { [POOL_ID_ENV]: id },
    };
  }

  /** The servers chats are given have changed: one `isGiven` no longer names is stopped and answers nobody. */
  async withdraw(isGiven: (name: string, cwd: string | undefined) => boolean): Promise<void> {
    for (const sh of this.shared.values()) {
      sh.withdrawn = !isGiven(sh.spec.name, sh.cwd);
      if (sh.withdrawn) await this.stopUpstream(sh);
    }
  }

  private idOf(spec: SharedMcpSpec, cwd: string | undefined): string {
    return hostMark(this.secret, 'mcp', spec.command, spec.args, spec.env, cwd ?? null);
  }

  /** Start the HTTP endpoint on the socket (idempotent). */
  async listen(): Promise<void> {
    if (this.closed) throw new Error('shared MCP pool is closed');
    this.listening ??= (async () => {
      const http = createServer((req, res) => {
        void this.handle(req, res).catch((err: unknown) => {
          this.log(`shared mcp: request failed: ${String(err)}`);
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: String(err) }));
          } else {
            res.end();
          }
        });
      });
      await listenOnSocket(http, this.socketPath);
      this.ready = true;
      this.http = http;
      // Rewritten at once, so entries this version dropped (they held an environment) leave the disk.
      this.persist();
      this.sweep = setInterval(() => void this.reap(), 60_000);
      this.sweep.unref();
    })();
    await this.listening;
  }

  /** Stop the endpoint and every upstream child. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.sweep) clearInterval(this.sweep);
    for (const sh of this.shared.values()) {
      await this.stopUpstream(sh);
    }
    this.shared.clear();
    const http = this.http;
    if (http) {
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
    }
  }

  private restore(): void {
    if (!this.stateFile) return;
    let raw: string;
    try {
      raw = readFileSync(this.stateFile, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    try {
      const state = JSON.parse(raw) as PersistedState;
      if (state.v !== 3) return;
      for (const { spec, cwd } of state.servers) {
        this.shared.set(this.idOf(spec, cwd ?? undefined), new Shared(spec, cwd ?? undefined));
      }
    } catch (err) {
      this.shared.clear();
      this.log(
        `shared mcp: ${this.stateFile} is unreadable, chats started earlier lose their MCP servers: ${String(err)}`,
      );
    }
  }

  private persist(): void {
    if (!this.stateFile) return;
    const state: PersistedState = {
      v: 3,
      servers: [...this.shared.values()].map(({ spec, cwd }) => ({
        spec,
        cwd: cwd ?? null,
      })),
    };
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.stateFile);
  }

  /** Number of upstream children currently running (for tests and diagnostics). */
  runningCount(): number {
    return [...this.shared.values()].filter((s) => s.upstream !== undefined).length;
  }

  private async handle(
    req: IncomingMessage,
    res: import('node:http').ServerResponse,
  ): Promise<void> {
    const m = /^\/mcp\/([0-9a-f]+)$/.exec(req.url ?? '');
    const sh = m ? this.shared.get(m[1]!) : undefined;
    if (!sh || sh.withdrawn) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    sh.lastUsed = Date.now();
    const body = await readJson(req);
    const up = await this.ensureUpstream(sh);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = this.buildServer(sh, up);
    sh.inflight++;
    res.once('close', () => {
      sh.inflight--;
      sh.lastUsed = Date.now();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  /** The face of the shared client for one request: forwards it upstream. */
  private buildServer(sh: Shared, up: Upstream): Server {
    const server = new Server(
      { name: sh.spec.name, version: '1.0.0' },
      {
        capabilities: up.capabilities,
        ...(up.instructions ? { instructions: up.instructions } : {}),
      },
    );
    const opts = { timeout: this.toolTimeoutMs, resetTimeoutOnProgress: true };
    const client = async (): Promise<Client> => {
      sh.lastUsed = Date.now();
      return (await this.ensureUpstream(sh)).client;
    };
    if (up.capabilities.tools) {
      server.setRequestHandler(ListToolsRequestSchema, async (r) =>
        (await client()).listTools(r.params, opts),
      );
      server.setRequestHandler(CallToolRequestSchema, async (r) =>
        (await client()).callTool(r.params, undefined, opts),
      );
    }
    if (up.capabilities.resources) {
      server.setRequestHandler(ListResourcesRequestSchema, async (r) =>
        (await client()).listResources(r.params, opts),
      );
      server.setRequestHandler(ListResourceTemplatesRequestSchema, async (r) =>
        (await client()).listResourceTemplates(r.params, opts),
      );
      server.setRequestHandler(ReadResourceRequestSchema, async (r) =>
        (await client()).readResource(r.params, opts),
      );
    }
    if (up.capabilities.prompts) {
      server.setRequestHandler(ListPromptsRequestSchema, async (r) =>
        (await client()).listPrompts(r.params, opts),
      );
      server.setRequestHandler(GetPromptRequestSchema, async (r) =>
        (await client()).getPrompt(r.params, opts),
      );
    }
    return server;
  }

  private ensureUpstream(sh: Shared): Promise<Upstream> {
    if (sh.upstream) return sh.upstream;
    const key = commandKey(sh.spec);
    // Starts of one command wait their turn, so folders asking at once learn from the first
    // failure instead of each starting (and each opening a sign-in) before it is known.
    const before = this.starting.get(key);
    const p = (async (): Promise<Upstream> => {
      await before?.catch(() => undefined);
      const failed = this.failures.get(key);
      if (failed && Date.now() < failed.retryAt) {
        throw new Error(
          `${sh.spec.name} failed to start (${failed.error}); not tried again until ${new Date(failed.retryAt).toISOString()}`,
        );
      }
      try {
        const up = await this.start(sh, () => sh.upstream === p);
        this.failures.delete(key);
        return up;
      } catch (err) {
        this.recordFailure(sh.spec, err);
        throw err;
      }
    })();
    sh.upstream = p;
    this.starting.set(key, p);
    p.catch(() => {
      if (sh.upstream === p) sh.upstream = undefined;
    }).finally(() => {
      if (this.starting.get(key) === p) this.starting.delete(key);
    });
    return p;
  }

  /** Start the child and connect to it; `current` says whether this start is still the live one. */
  private async start(sh: Shared, current: () => boolean): Promise<Upstream> {
    const spec = await resolveMcpSpec<SharedMcpSpec>(sh.spec);
    const transport = new StdioClientTransport({
      command: spec.command,
      args: spec.args,
      env: { ...(process.env as Record<string, string>), ...spec.env },
      ...(sh.cwd ? { cwd: sh.cwd } : {}),
      stderr: 'inherit',
    });
    const client = new Client({ name: 'patch-shared-mcp', version: '1.0.0' });
    transport.onclose = () => {
      // The child went away: the next request starts a fresh one.
      if (current()) sh.upstream = undefined;
      this.log(`shared mcp: ${sh.spec.name} exited`);
    };
    this.log(`shared mcp: starting ${sh.spec.name} (${sh.spec.command})`);
    try {
      await client.connect(transport, { timeout: this.startTimeoutMs });
    } catch (err) {
      // A child that missed its start is stopped, or it lives on unanswered (and a sign-in
      // bridge keeps its browser tab waiting).
      await client.close().catch(() => undefined);
      throw err;
    }
    return {
      client,
      capabilities: client.getServerCapabilities() ?? {},
      instructions: client.getInstructions(),
    };
  }

  private recordFailure(spec: SharedMcpSpec, err: unknown): void {
    const key = commandKey(spec);
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    const wait = Math.min(this.maxRetryMs, this.retryMs * 2 ** (count - 1));
    const error = err instanceof Error ? err.message : String(err);
    this.failures.set(key, { count, retryAt: Date.now() + wait, error });
    const message = `MCP server "${spec.name}" failed to start: ${error}`;
    this.log(`shared mcp: ${message}; next try in ${Math.round(wait / 1000)}s`);
    if (count === 1) this.onFailed(spec.name, message);
  }

  private async stopUpstream(sh: Shared): Promise<void> {
    const p = sh.upstream;
    sh.upstream = undefined;
    if (!p) return;
    const up = await p.catch(() => undefined);
    await up?.client.close().catch(() => undefined);
  }

  private async reap(): Promise<void> {
    const now = Date.now();
    for (const sh of this.shared.values()) {
      if (sh.upstream && sh.inflight === 0 && now - sh.lastUsed >= this.idleMs) {
        this.log(`shared mcp: stopping idle ${sh.spec.name}`);
        await this.stopUpstream(sh);
      }
    }
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
