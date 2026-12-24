// A REAL server and host for the browser layer, with the real web app served
// against them (spec/19-testing.md § Load targets). The other specs here run the
// component harness with no backend; the load targets cannot — they assert on
// what the real client does with what a real server sends, and on how long it
// takes. The only substitute is the agent backend (the server test harness's
// mock), exactly as in the server's own e2e suite.
//
// The web app is served by its own vite dev server, started here on a port of
// its own and proxied to the server, so nothing is shared with the harness
// vite the other specs use.

import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, WebSocketRoute } from '@playwright/test';
import type { WireEvent } from '@patch/wire';
import { startHarness, type E2EHarness } from '../../../server/test/e2e/harness.js';

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((res, rej) => {
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', res);
  });
  const port = (srv.address() as { port: number }).port;
  await new Promise<void>((res) => srv.close(() => res()));
  return port;
}

export interface RealStack {
  harness: E2EHarness;
  /** http://127.0.0.1:<port> — the real web app, proxied to the real server. */
  appUrl: string;
  /** A fresh surface credential for a browser (one per device). */
  credential(surfaceId: string): Promise<string>;
  /** Make the chat the server's record holds, with `count` assistant entries `e0`..`e<count-1>`. */
  seedChat(chatId: string, count: number, name?: string, bytes?: number): Promise<void>;
  /** Entries the host reports from `fromSeq` on, as a running turn would. */
  say(chatId: string, fromSeq: number, count: number, bytes?: number): void;
  close(): Promise<void>;
}

export const entryText = (seq: number): string => `entry-${String(seq).padStart(6, '0')}`;

export async function startRealStack(
  opts: { transcribe?: (audio: Buffer, format: string) => Promise<string> } = {},
): Promise<RealStack> {
  const harness = await startHarness({ unsyncedOutbox: true, ...opts });
  const port = await freePort();
  const vite: ChildProcess = spawn(
    'npx',
    ['vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    {
      cwd: WEB_ROOT,
      env: { ...process.env, PATCH_API_PROXY: harness.httpBase },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let log = '';
  vite.stdout?.on('data', (d: Buffer) => (log += d.toString()));
  vite.stderr?.on('data', (d: Buffer) => (log += d.toString()));
  const appUrl = `http://127.0.0.1:${port}`;
  const started = Date.now();
  for (;;) {
    if (vite.exitCode !== null) throw new Error(`realStack: vite exited early\n${log}`);
    try {
      const r = await fetch(`${appUrl}/app/`);
      if (r.ok) break;
    } catch {
      // not listening yet
    }
    if (Date.now() - started > 60_000) throw new Error(`realStack: vite never came up\n${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }

  const message = (chatId: string, seq: number, bytes = 0): WireEvent =>
    ({
      type: 'chat.message',
      chatId,
      role: 'assistant',
      content: bytes > 0 ? `${entryText(seq)} ${'x'.repeat(bytes)}` : entryText(seq),
      seq,
    }) as WireEvent;

  return {
    harness,
    appUrl,
    credential: (surfaceId) => harness.mintSurface(surfaceId),
    async seedChat(chatId, count, name = chatId, bytes = 0) {
      harness.link.send({
        type: 'chat.spawned',
        chatId,
        hostId: harness.hostId,
        folder: harness.folder,
      } as WireEvent);
      harness.link.send({
        type: 'chat.state',
        chatId,
        permissionMode: 'bypassPermissions',
        chatStatus: { state: 'idle', since: 0 },
        lastUpdated: Date.now(),
        pinned: false,
        pinnedAt: null,
        status: 'active',
        name,
        preview: '',
        folder: harness.folder,
      } as WireEvent);
      for (let seq = 0; seq < count; seq++) harness.link.send(message(chatId, seq, bytes));
      // The server has committed the last entry once a surface can read it.
      let probe = await harness.connectSurface(`seed-probe-${chatId}`);
      let probes = 0;
      try {
        const deadline = Date.now() + 60_000;
        let last: number | undefined;
        for (;;) {
          // Listen before asking: a reply that lands while nothing waits is lost,
          // and a first page that is not yet complete (the server still taking
          // the entries in, as on a slow disk) would then never be seen again.
          // A request made before the server has taken the chat in can go
          // unanswered: ask again until the deadline, which still fails loudly.
          const reply = probe.waitFor('chat.history', undefined, 5000);
          try {
            probe.send({
              type: 'chat.history_request',
              requestId: 'seed',
              chatId,
              limit: 1,
            } as never);
          } catch (e) {
            // The server drops a surface that falls too far behind the live
            // entries while it is still taking the seed in (1013 'too far
            // behind'). That is the probe, not the seed: reconnect it and ask
            // again, until the deadline, which still fails loudly.
            reply.catch(() => undefined);
            if (Date.now() > deadline) throw e;
            await probe.close().catch(() => undefined);
            probe = await harness.connectSurface(`seed-probe-${chatId}-${++probes}`);
            continue;
          }
          const page = await reply.catch((e: unknown) => {
            if (Date.now() > deadline) {
              throw new Error(
                `seedChat: no history for ${chatId} (last seq ${last}): ${String(e)}`,
              );
            }
            return null;
          });
          if (page !== null) {
            last = (page.entries.at(-1) as { seq?: number } | undefined)?.seq;
            if (last === count - 1) break;
            if (Date.now() > deadline) throw new Error(`seedChat: server stopped at seq ${last}`);
          }
          await new Promise((r) => setTimeout(r, 100));
        }
      } finally {
        await probe.close();
      }
    },
    say(chatId, fromSeq, count, bytes = 0) {
      for (let i = 0; i < count; i++) harness.link.send(message(chatId, fromSeq + i, bytes));
    },
    async close() {
      vite.kill('SIGTERM');
      await harness.close();
    },
  };
}

/**
 * A link between a page and its server that goes wrong. Install it before the page opens its socket; it passes
 * frames through until told otherwise. `dead` leaves a socket reading OPEN with nothing crossing it, either way,
 * until it is closed: healing does not revive it, as a half-open connection stays dead.
 */
export interface BadLink {
  /** Every frame, either way, arrives this much later, in order. */
  slow(ms: number): void;
  /** Open sockets stop passing frames and read OPEN; so does every socket dialled until `heal`. */
  dead(): void;
  /** Each socket is closed this long after it opens. */
  drop(everyMs: number): void;
  /** Open sockets are closed and every dial is closed at once. */
  down(): void;
  /** New sockets pass frames at once again. */
  heal(): void;
  /** The same faults for the page's REST calls, whose path matches `only` (every `/api/` call when absent). A call left hanging stays hanging. */
  readonly rest: {
    slow(ms: number, only?: RegExp): Promise<void>;
    dead(only?: RegExp): Promise<void>;
    down(only?: RegExp): Promise<void>;
    heal(): void;
  };
  /** Sockets dialled so far, and sockets this link closed. */
  readonly dials: number;
  readonly drops: number;
}

type Mode = { kind: 'pass' } | { kind: 'slow'; ms: number } | { kind: 'dead' } | { kind: 'down' };

export async function badLink(page: Page): Promise<BadLink> {
  let mode: Mode = { kind: 'pass' };
  let dropEvery: number | null = null;
  const open = new Set<{ ws: WebSocketRoute; dead: boolean }>();
  const link = { dials: 0, drops: 0 };
  const latency = (): number => (mode.kind === 'slow' ? mode.ms : 0);
  const cut = (ws: WebSocketRoute): void => {
    link.drops++;
    void ws.close({ code: 1011, reason: 'bad link' });
  };

  await page.routeWebSocket(/\/ws$/, (ws) => {
    link.dials++;
    if (mode.kind === 'down') return cut(ws);
    const held = { ws, dead: mode.kind === 'dead' };
    open.add(held);
    ws.onClose(() => open.delete(held));
    if (dropEvery !== null) setTimeout(() => cut(ws), dropEvery).unref();
    if (held.dead) return;
    const server = ws.connectToServer();
    const lane = (to: (message: string | Buffer) => void) => {
      let last: Promise<unknown> = Promise.resolve();
      return (message: string | Buffer): void => {
        if (held.dead) return;
        const ready = new Promise((resolve) => setTimeout(resolve, latency()));
        last = last.then(() => ready).then(() => !held.dead && to(message));
      };
    };
    ws.onMessage(lane((m) => server.send(m)));
    server.onMessage(lane((m) => ws.send(m)));
    server.onClose(() => void ws.close());
  });

  let rest: { mode: Mode; only: RegExp | undefined } = { mode: { kind: 'pass' }, only: undefined };
  let routed = false;
  /** The page's REST calls pass through the test only once a fault is asked for, so a spec that wants none sees the browser's own requests. */
  const faultRest = async (mode: Mode, only: RegExp | undefined): Promise<void> => {
    rest = { mode, only };
    if (routed) return;
    routed = true;
    await page.route('**/api/**', async (route) => {
      const { mode: m, only: path } = rest;
      if (path && !path.test(new URL(route.request().url()).pathname)) return route.continue();
      if (m.kind === 'dead') return;
      if (m.kind === 'down') return route.abort('connectionfailed');
      if (m.kind === 'slow') await new Promise((resolve) => setTimeout(resolve, m.ms));
      return route.continue().catch(() => undefined);
    });
  };

  return {
    rest: {
      slow: (ms, only) => faultRest({ kind: 'slow', ms }, only),
      dead: (only) => faultRest({ kind: 'dead' }, only),
      down: (only) => faultRest({ kind: 'down' }, only),
      heal: () => void (rest = { mode: { kind: 'pass' }, only: undefined }),
    },
    slow: (ms) => void (mode = { kind: 'slow', ms }),
    dead() {
      mode = { kind: 'dead' };
      for (const held of open) held.dead = true;
    },
    drop: (everyMs) => void (dropEvery = everyMs),
    down() {
      mode = { kind: 'down' };
      for (const { ws } of [...open]) cut(ws);
    },
    heal() {
      mode = { kind: 'pass' };
      dropEvery = null;
    },
    get dials() {
      return link.dials;
    },
    get drops() {
      return link.drops;
    },
  };
}

/** The composer stays shut while no provider account is connected; the real stack has none, so the page is told it has one. */
export async function withAccountConnected(page: Page): Promise<void> {
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const state = (await res.json()) as { shared: { secrets: Record<string, unknown> } };
    state.shared.secrets['claude'] = [{ id: 'a1', label: 'Default', connected: true }];
    await route.fulfill({ response: res, json: state });
  });
}
