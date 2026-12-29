// Terminal frame routing through the hub (spec/03 § Terminal sessions).
//
// The hub is a relay for these: it must forward the four surface→host frames
// STAMPED with the originating surfaceId (so the host streams output back to
// that surface alone), and it must route the host's output frames to that one
// surface rather than fanning them out to every connected client.

import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import pino from 'pino';
import { decode, type WireEvent } from '@patch/wire';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { ConnectedSurface } from '../src/areas/connections.js';
import { newPieces } from './helpers/new-hub.js';

const silentLogger = pino({ level: 'silent' });

type Pieces = ReturnType<typeof newPieces>;

class FakeSocket extends EventEmitter {
  sent: string[] = [];
  closed: { code?: number; reason?: string }[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closed.push({ code, reason });
    this.emit('close');
  }
}

function makeHub(extra: { terminalLossWindowMs?: number } = {}): {
  pieces: ReturnType<typeof newPieces>;
  link: InProcessHostLink;
} {
  const registry = Registry.load(mkdtempSync(join(tmpdir(), 'patch-wshub-term-')));
  const account = registry.bootstrapAccount();
  // `patch.terminal.open` names a host, and the hub refuses one that is not
  // registered (spec/03 § Host events) — so the fixture registers it.
  registry.setDaemonKey({ hostId: 'd1', publicKey: account.userPublicKey, issuedAt: 1 });
  const link = new InProcessHostLink();
  const pieces = newPieces({
    logger: silentLogger,
    registry,
    presence: new PresenceTracker(),
    hostLink: link,
    idGenerator: () => 'id-1',
    helloTimeoutMs: 60_000,
    ...extra,
  });
  return { pieces, link };
}

function conn(surfaceId: string, socket: FakeSocket): ConnectedSurface {
  return {
    socket,
    accountId: 'acc',
    surfaceId,
    surfaceKind: 'web',
    watchedChats: new Set<string>(),
  } as unknown as ConnectedSurface;
}

describe('WsHub — terminal frames', () => {
  it('forwards each surface→host terminal frame stamped with the surfaceId', () => {
    const { pieces, link } = makeHub();
    const socket = new FakeSocket();
    const frames: WireEvent[] = [
      {
        type: 'patch.terminal.open',
        hostId: 'd1',
        sessionId: 't1',
        folder: '/home/tom/projects',
      },
      { type: 'patch.terminal.input', sessionId: 't1', data: 'git clone x\n' },
      { type: 'patch.terminal.signal', sessionId: 't1', signal: 'SIGINT' },
      // A PTY session's window change rides the same session routing.
      { type: 'patch.terminal.resize', sessionId: 't1', cols: 48, rows: 20 },
      { type: 'patch.terminal.close', sessionId: 't1' },
    ];
    for (const f of frames) {
      pieces.surfaceFrames.handle(conn('srf-A', socket), f, silentLogger);
    }
    expect(link.sent.map((s) => s.event.type)).toEqual(frames.map((f) => f.type));
    for (const s of link.sent) {
      expect((s.event as { forSurfaceId?: string }).forSurfaceId).toBe('srf-A');
      expect(s.surfaceId).toBe('srf-A');
    }
    expect(socket.closed).toHaveLength(0);
  });

  it('routes host terminal output to the owning surface only', async () => {
    const { pieces, link } = makeHub();
    const a = new FakeSocket();
    const b = new FakeSocket();
    pieces.connections.addConn(conn('srf-A', a) as never);
    pieces.connections.addConn(conn('srf-B', b) as never);

    await link.emit({
      type: 'patch.terminal.output',
      sessionId: 't1',
      stream: 'stdout',
      data: 'Cloning into repo...\n',
      forSurfaceId: 'srf-A',
    });

    expect(a.sent).toHaveLength(1);
    expect(decode(Buffer.from(a.sent[0]))).toMatchObject({
      type: 'patch.terminal.output',
      sessionId: 't1',
    });
    expect(b.sent).toHaveLength(0);
  });
  it('tells only the owning surface its shell is lost once the host stays away', async () => {
    const { pieces } = makeHub({ terminalLossWindowMs: 40 });
    const a = new FakeSocket();
    const b = new FakeSocket();
    pieces.connections.addConn(conn('srf-A', a) as never);
    pieces.connections.addConn(conn('srf-B', b) as never);
    pieces.surfaceFrames.handle(
      conn('srf-A', a),
      { type: 'patch.terminal.open', hostId: 'd1', sessionId: 't1' },
      silentLogger,
    );

    pieces.hostPresence.resolveLost('d1');
    await new Promise((r) => setTimeout(r, 120));

    const exits = a.sent
      .map((m) => decode(Buffer.from(m)))
      .filter((e) => e.type === 'patch.terminal.exit');
    expect(exits).toMatchObject([{ sessionId: 't1', code: null, reason: 'daemon_shutdown' }]);
    expect(
      b.sent.map((m) => decode(Buffer.from(m))).filter((e) => e.type === 'patch.terminal.exit'),
    ).toHaveLength(0);
  });

  describe('a terminal session across its host going away', () => {
    const exitsOf = (sock: FakeSocket) =>
      sock.sent.map((m) => decode(Buffer.from(m))).filter((e) => e.type === 'patch.terminal.exit');
    const openPty = (pieces: Pieces, sock: FakeSocket): void => {
      pieces.connections.addConn(conn('srf-A', sock) as never);
      pieces.surfaceFrames.handle(
        conn('srf-A', sock),
        { type: 'patch.terminal.open', hostId: 'd1', sessionId: 't1', pty: { cols: 80, rows: 24 } },
        silentLogger,
      );
    };
    const goOffline = (pieces: Pieces): void => {
      pieces.hostPresence.resolveLost('d1');
    };

    it('keeps its route and tells the surface nothing while the host is away', () => {
      const { pieces } = makeHub();
      const a = new FakeSocket();
      openPty(pieces, a);
      goOffline(pieces);
      expect(exitsOf(a)).toEqual([]);
      expect(pieces.terminals.hostOfSession('t1', 'srf-A')).toBe('d1');
      // The surface can still address it: its keystrokes are not refused.
      pieces.surfaceFrames.handle(
        conn('srf-A', a),
        { type: 'patch.terminal.input', sessionId: 't1', data: 'ls\r' },
        silentLogger,
      );
      const errors = a.sent
        .map((m) => decode(Buffer.from(m)))
        .filter((e) => e.type === 'patch.terminal.error');
      expect(errors).toEqual([]);
    });

    it('a host that returns inside the window keeps the session, and no loss is ever reported', async () => {
      const { pieces, link } = makeHub({ terminalLossWindowMs: 40 });
      const a = new FakeSocket();
      openPty(pieces, a);
      goOffline(pieces);
      link.addOnlineHost('d1');
      await new Promise((r) => setTimeout(r, 120));
      expect(exitsOf(a)).toEqual([]);
      expect(pieces.terminals.hostOfSession('t1', 'srf-A')).toBe('d1');
    });

    it('is reported lost only once the host has stayed away past the window', async () => {
      const { pieces } = makeHub({ terminalLossWindowMs: 40 });
      const a = new FakeSocket();
      openPty(pieces, a);
      goOffline(pieces);
      expect(exitsOf(a)).toEqual([]);
      await new Promise((r) => setTimeout(r, 120));
      expect(exitsOf(a)).toMatchObject([
        { sessionId: 't1', code: null, reason: 'daemon_shutdown' },
      ]);
      expect(pieces.terminals.hostOfSession('t1', 'srf-A')).toBeUndefined();
    });

    it('a pipe session outlives the host going away too: its shell runs under its own runner', () => {
      const { pieces } = makeHub();
      const a = new FakeSocket();
      openPty(pieces, a);
      pieces.surfaceFrames.handle(
        conn('srf-A', a),
        { type: 'patch.terminal.open', hostId: 'd1', sessionId: 'pipe1' },
        silentLogger,
      );
      goOffline(pieces);
      expect(exitsOf(a)).toEqual([]);
      expect(pieces.terminals.hostOfSession('pipe1', 'srf-A')).toBe('d1');
      expect(pieces.terminals.hostOfSession('t1', 'srf-A')).toBe('d1');
    });
  });

  it('lets no other surface type into a session, close it or open it again under its id', () => {
    const { pieces, link } = makeHub();
    const owner = new FakeSocket();
    const other = new FakeSocket();
    const open = { type: 'patch.terminal.open', hostId: 'd1', sessionId: 't1' } as const;
    pieces.surfaceFrames.handle(conn('srf-A', owner), open, silentLogger);
    const relayed = link.sent.length;
    const tries: WireEvent[] = [
      { type: 'patch.terminal.input', sessionId: 't1', data: 'rm -rf ~\n' },
      { type: 'patch.terminal.signal', sessionId: 't1', signal: 'SIGINT' },
      { type: 'patch.terminal.close', sessionId: 't1' },
      open,
    ];
    for (const frame of tries) {
      pieces.surfaceFrames.handle(conn('srf-B', other), frame, silentLogger);
    }
    expect(link.sent).toHaveLength(relayed);
    expect(other.sent.map((m) => decode(Buffer.from(m)).type)).toEqual(
      tries.map(() => 'patch.terminal.error'),
    );
    expect(pieces.terminals.hostOfSession('t1', 'srf-A')).toBe('d1');
  });
});
