// The server listens before it migrates. The gate is the HTTP server that is listening from the first moment of
// the boot: until the app is built it answers /api/healthz with the migration's progress and everything else
// with 503, so a client says "Migrating records" rather than hanging; once the app is ready it hands every
// request, upgrade and bad connection to the app's own server.

import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { MigrationProgress } from './migration/migration.js';
import { GIT_SHA, VERSION } from './version.js';

/** What a migrating server reports, on /api/healthz and /api/migration. */
export interface MigratingStatus {
  phase: MigrationProgress['phase'];
  chatsDone: number;
  chatsTotal: number;
  bytesDone: number;
  bytesTotal: number;
  tick: number;
}

export function migratingStatus(p: MigrationProgress): MigratingStatus {
  return {
    phase: p.phase,
    chatsDone: p.chatsDone,
    chatsTotal: p.chatsTotal,
    bytesDone: p.bytesDone,
    bytesTotal: p.bytesTotal,
    tick: p.tick,
  };
}

const STARTING: MigratingStatus = {
  phase: 'idle',
  chatsDone: 0,
  chatsTotal: 0,
  bytesDone: 0,
  bytesTotal: 0,
  tick: 0,
};

const send = (res: http.ServerResponse, status: number, body: unknown, extra = {}): void => {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(json),
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(json);
};

export class BootGate {
  /** The listening server. */
  readonly server: http.Server;
  /** The app's own server: it never listens; the gate feeds it once the app is ready. */
  private inner: http.Server | null = null;
  private migrating: MigratingStatus | null = null;
  private live = false;
  private stopSignals: (() => void) | null = null;

  constructor() {
    this.server = http.createServer((req, res) => this.answer(req, res));
    this.server.on('upgrade', (req, socket: Duplex, head) => {
      if (this.live && this.inner) this.inner.emit('upgrade', req, socket, head);
      else {
        socket.end(
          'HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\nretry-after: 5\r\n\r\n',
        );
      }
    });
  }

  /** For Fastify's `serverFactory`: its server is built here so the gate can hand requests to it. */
  readonly serverFactory = (handler: http.RequestListener): http.Server => {
    this.inner = http.createServer(handler);
    return this.inner;
  };

  /** What the migration has reached; the first call is what makes the server say it is migrating. */
  setProgress(progress: MigrationProgress): void {
    this.migrating = migratingStatus(progress);
  }

  /** True while the gate is the one answering. */
  get isMigrating(): boolean {
    return !this.live && this.migrating !== null;
  }

  private answer(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (this.live && this.inner) {
      this.inner.emit('request', req, res);
      return;
    }
    const path = (req.url ?? '').split('?')[0];
    const status = this.migrating ?? STARTING;
    if (req.method === 'GET' && path === '/api/healthz') {
      send(res, 200, { ok: true, version: VERSION, gitSha: GIT_SHA, migrating: status });
    } else if (req.method === 'GET' && path === '/api/migration') {
      send(res, 200, { migrating: status });
    } else {
      send(
        res,
        503,
        { error: 'migrating', message: 'Migrating records', migrating: status },
        { 'retry-after': '5' },
      );
    }
  }

  /** A stop while migrating closes the listener and exits 0; the import resumes from where it got to. */
  stopOnSignals(exit: (code: number) => void, log: (msg: string) => void): void {
    const stop = (signal: string): void => {
      log(`patch-server stopping during the migration (${signal}); it resumes on the next start`);
      this.server.close();
      this.server.closeAllConnections();
      exit(0);
    };
    const onTerm = (): void => stop('SIGTERM');
    const onInt = (): void => stop('SIGINT');
    process.once('SIGTERM', onTerm);
    process.once('SIGINT', onInt);
    this.stopSignals = () => {
      process.off('SIGTERM', onTerm);
      process.off('SIGINT', onInt);
    };
  }

  /** The app is ready to serve: from here the gate only passes traffic through. */
  handOver(): void {
    if (!this.inner) throw new Error('the gate was never given the app server');
    this.stopSignals?.();
    this.stopSignals = null;
    // The app's own settings for how long a connection may idle, which Fastify set on its server.
    this.server.keepAliveTimeout = this.inner.keepAliveTimeout;
    this.server.requestTimeout = this.inner.requestTimeout;
    this.server.headersTimeout = this.inner.headersTimeout;
    this.server.on('clientError', (err, socket) => this.inner!.emit('clientError', err, socket));
    this.live = true;
  }

  /** Closes the listener, ending idle connections: what `app.close()` does for a server it listens on. */
  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      if (!this.server.listening) return resolve();
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }
}
