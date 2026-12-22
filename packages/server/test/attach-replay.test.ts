// G1-15 attach-path regression, end-to-end against the REAL server + REAL
// Host, driven by the REAL TUI transport (`PatchWsClient` from @patch/cli).
//
// Reproduces the reviewer's defect: attaching to a PRE-EXISTING chat (the
// `patch attach <id>` path) must render the existing wire stream. Previously
// the attach path never tracked the chat or asked for its history, so the
// event pane stayed empty. `PatchWsClient.attachChat()` — called by ChatView
// on mount — tracks the chat and asks the server for its history; this test
// proves the assistant message actually arrives at the attaching surface.

import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { LogRecord, type WireEvent } from '@patch/wire';
import { Daemon } from '../../host/src/chatRunner.js';
import { createMetaStore } from '../../host/src/meta.js';
import { createMockSdkBackend } from '../../host/src/providers/claude/mock.js';
import { createClaudeSessionProbe, encodeFolder } from '../../host/src/history.js';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import {
  fanOut,
  type HostEventGate,
  type HostEventHandler,
  type HostLink,
} from '../src/host-link.js';
// The REAL TUI transport — the exact code ChatView mounts behind.
import { PatchWsClient } from '../../cli/src/transport/ws.js';
import { fakeAccountService, withAvailability } from '../../host/src/testingAccountService.js';

const silent = pino({ level: 'silent' });

class WiredHostLink implements HostLink {
  // Presence names the host it describes; a stand-in link is still a
  // host, so it answers with one.
  hostId(): string | null {
    return 'd1';
  }
  private readonly handlers = new Set<HostEventHandler>();
  daemon!: Daemon;
  private gate: HostEventGate | null = null;
  setEventGate(gate: HostEventGate): void {
    this.gate = gate;
  }
  private frames: Promise<void> = Promise.resolve();
  emit = (event: WireEvent): Promise<void> => {
    const done = this.frames.then(async () => {
      const gated = this.gate ? await this.gate(event, 'd1') : event;
      const { pending } = fanOut(this.handlers, gated, 'd1', (err) =>
        console.error('WiredHostLink: event handler threw', err),
      );
      await pending;
    });
    this.frames = done.catch(() => undefined);
    return done;
  };
  send(_surfaceId: string, event: WireEvent): boolean {
    void this.handle(event);
    return true;
  }
  private async handle(event: WireEvent): Promise<void> {
    switch (event.type) {
      case 'chat.spawn_request':
        await this.daemon.spawner.spawn({
          folder: event.folder,
          ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
          ...(event.chatId !== undefined ? { chatId: event.chatId } : {}),
          ...(event.localId !== undefined ? { localId: event.localId } : {}),
        });
        return;
      case 'chat.input':
        await this.daemon.intake.sendInput({
          chatId: event.chatId,
          message: event.message,
          localId: event.localId,
        });
        return;
      default:
      // ignored
    }
  }
  onEvent(h: HostEventHandler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }
  onStatus(): () => void {
    return () => undefined;
  }
  // The multi-host surface of HostLink (spec/03 § Host events): the hub
  // greets and routes per host, so a stand-in link answers per host too.
  onlineHostIds(): string[] {
    return ['d1'];
  }
  /** The protocol every fake host speaks; a test of an older host sets it. */
  hostProtocol: number = WIRE_PROTOCOL_VERSION;
  protocolOf(_hostId: string): number {
    return this.hostProtocol;
  }

  isOnline(hostId: string): boolean {
    return hostId === 'd1';
  }
  sendTo(_hostId: string, surfaceId: string, event: WireEvent): boolean {
    this.send(surfaceId, event);
    return true;
  }
  moveOwed(): void {}
  onHostStatus(): () => void {
    return () => undefined;
  }
  lastConnectedAt(): number | null {
    return Date.now();
  }
  injectHostEvent(event: WireEvent): void {
    this.emit(event);
  }
  expectSpawn(): void {}
  forgetSpawn(): void {}
  forget(): boolean {
    return false;
  }
  status(): 'online' | 'offline' {
    return 'online';
  }
  async close(): Promise<void> {}
}

describe('G1-15: attach path renders the existing wire stream (real PatchWsClient)', () => {
  let dataDir: string;
  let patchHome: string;
  let folder: string;
  let claudeRoot: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'patch-attach-data-'));
    patchHome = mkdtempSync(join(tmpdir(), 'patch-attach-home-'));
    folder = mkdtempSync(join(tmpdir(), 'patch-attach-folder-'));
    claudeRoot = mkdtempSync(join(tmpdir(), 'patch-attach-claude-'));
    mkdirSync(folder, { recursive: true });
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(patchHome, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
    rmSync(claudeRoot, { recursive: true, force: true });
  });

  it('attachChat replays a pre-existing chat to a fresh surface', async () => {
    // Bootstrap account + two surfaces (the driver and the attacher).
    const user = generateUserKeypair(() => new Uint8Array(32).fill(70));
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    // The host this fixture spawns on has to be registered — a host-addressed
    // ingress refuses an unknown id (spec/04 § Spawn).
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({
      surfaceId: 'srf-a',
      surfaceKind: 'terminal',
      label: 'driver',
      issuedAt: 1,
    });
    registry.upsertSurface({
      surfaceId: 'srf-b',
      surfaceKind: 'terminal',
      label: 'attacher',
      issuedAt: 2,
    });
    const jwtDriver = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-a',
      surfaceKind: 'terminal',
      label: 'driver',
    });
    const jwtAttacher = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-b',
      surfaceKind: 'terminal',
      label: 'attacher',
    });

    const link = new WiredHostLink();
    const sdk = createMockSdkBackend();
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(patchHome),
      sdkBackend: sdk,
      ...withAvailability(fakeAccountService()),
      emit: (e) => link.emit(e),
      logger: silent,
      sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: claudeRoot }),
    });
    link.daemon = daemon;

    const built = await buildAll({ logger: false, registry, hostLink: link });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = built.app.server.address() as AddressInfo;
    const url = `ws://127.0.0.1:${addr.port}/ws`;

    // Driver surface (WireTestClient is fine here — it's just producing output).
    const driver = new WireTestClient({ url, auth: jwtDriver, clientType: 'surface-cli' });
    await driver.connect();
    await driver.waitFor('host.online');

    const spawnRes = await built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${jwtDriver}` },
      payload: { hostId: 'd1', folder },
    });
    expect(spawnRes.statusCode).toBe(202);
    const chatId = (spawnRes.json() as { chatId: string }).chatId;
    await driver.waitFor('chat.spawned', (e) => e.chatId === chatId);

    driver.send({ type: 'chat.focus_change', chatId });
    await new Promise((r) => setTimeout(r, 30));
    sdk.enqueue([
      { type: 'result', sessionId: 'sess-attach' },
      { type: 'assistant', content: 'history line from the agent', sessionId: 'sess-attach' },
    ]);
    driver.sendInput({ chatId, message: 'hi', localId: 'LA' });
    await driver.waitFor('chat.message', (e) => e.chatId === chatId);
    await driver.close();

    // Persist a JSONL so replay has the assistant line to serve.
    const projDir = join(claudeRoot, encodeFolder(folder));
    mkdirSync(projDir, { recursive: true });
    writeFileSync(
      join(projDir, 'sess-attach.jsonl'),
      [
        JSON.stringify({ type: 'user', message: { content: 'hi' } }),
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'history line from the agent' }] },
        }),
      ].join('\n'),
    );

    // ── ATTACH PATH ──────────────────────────────────────────────────────
    // The fresh surface uses the REAL PatchWsClient and ONLY calls attachChat
    // (exactly what ChatView does on mount). No sendInput, no manual replay.
    const attacher = new PatchWsClient({
      url,
      bearer: jwtAttacher,
      clientType: 'surface-cli',
      noAutoReconnect: true,
    });
    const rendered: string[] = [];
    attacher.on('chat.message', (e) => {
      if (e.chatId === chatId) rendered.push(e.content);
    });
    await attacher.connect();
    // This is the one call ChatView makes on mount for the attach path.
    attacher.attachChat(chatId);

    // Wait for the replayed history to arrive.
    const deadline = Date.now() + 2000;
    while (!rendered.includes('history line from the agent') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await attacher.close();
    await built.app.close();
    daemon.shutdown();

    // Without the fix the pane stays empty; with it the replayed line arrives.
    expect(rendered).toContain('history line from the agent');
  });

  it("keeps the chat's own history log across a real turn and a host restart (spec/04 § History)", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(71));
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({
      surfaceId: 'srf-h',
      surfaceKind: 'terminal',
      label: 'h',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-h',
      surfaceKind: 'terminal',
      label: 'h',
    });
    const link = new WiredHostLink();
    const startHost = (): Daemon => {
      const d = new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(patchHome),
        sdkBackend: createMockSdkBackend({ claudeProjectsRoot: claudeRoot }),
        ...withAvailability(fakeAccountService()),
        emit: (e) => link.emit(e),
        logger: silent,
        sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: claudeRoot }),
      });
      link.daemon = d;
      return d;
    };
    let daemon = startHost();
    const built = await buildAll({ logger: false, registry, hostLink: link });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = built.app.server.address() as AddressInfo;
    const client = new WireTestClient({
      url: `ws://127.0.0.1:${addr.port}/ws`,
      auth: jwt,
      clientType: 'surface-cli',
    });
    await client.connect();
    await client.waitFor('host.online');
    const spawnRes = await built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { hostId: 'd1', folder },
    });
    const chatId = (spawnRes.json() as { chatId: string }).chatId;
    await client.waitFor('chat.spawned', (e) => e.chatId === chatId);
    client.send({ type: 'chat.focus_change', chatId });

    const logPath = join(patchHome, 'chats', chatId, 'events.jsonl');
    const readLog = (): LogRecord[] =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .filter((l) => l.length > 0)
        .map((l) => LogRecord.parse(JSON.parse(l)));
    const settled = async (n: number): Promise<void> => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        try {
          if (readLog().filter((r) => r.rec.k === 'turn.end').length >= n) return;
        } catch {
          // not written yet
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`turn ${n} never ended in the history log`);
    };

    client.sendInput({ chatId, message: '[[tool]] first turn', localId: 'H1' });
    await settled(1);
    const before = readLog();
    expect(before[0]!.rec).toEqual({ k: 'log.start' });
    expect(before.map((r) => r.rec.k)).toEqual([
      'log.start',
      'turn.start',
      'event',
      // Like the real SDK, the mock names its session on the first entry it
      // writes, so the session is recorded as soon as the turn says anything.
      'session',
      'event',
      'event',
      'event',
      'event',
      'turn.end',
    ]);
    const firstEvents = before.flatMap((r) => (r.rec.k === 'event' ? [r.rec.event] : []));
    expect(firstEvents.map((e) => e.type)).toEqual([
      'chat.message',
      'chat.message',
      'chat.tool_call',
      'chat.tool_result',
      'chat.message',
    ]);
    expect(firstEvents[0]).toMatchObject({
      role: 'user',
      content: '[[tool]] first turn',
      localId: 'H1',
    });
    expect(before.at(-1)!.rec).toMatchObject({ k: 'turn.end', outcome: 'completed' });

    // Restart the host under the same server.
    daemon.shutdown();
    daemon = startHost();
    daemon.startup.hydrate();
    // A surface redelivering the first turn's input is recognised across the restart.
    client.sendInput({ chatId, message: '[[tool]] first turn', localId: 'H1' });
    client.sendInput({ chatId, message: 'second turn', localId: 'H2' });
    await settled(2);
    const after = readLog();
    expect(after.slice(0, before.length)).toEqual(before);
    const added = after.slice(before.length);

    // The plain reply streams, so its seq is reserved before it finalises.
    expect(added.map((r) => r.rec.k)).toEqual([
      'turn.start',
      'event',
      'seq.reserve',
      'event',
      'turn.end',
    ]);
    const seqs = after.flatMap((r) => (r.rec.k === 'event' ? [r.seq] : []));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    const addedSeqs = added.flatMap((r) => (r.rec.k === 'event' ? [r.seq] : []));
    expect(Math.min(...addedSeqs)).toBeGreaterThan(Math.max(...firstEvents.map((e) => e.seq)));

    // The surface reads both turns back from the server's record, once the link has taken them all.
    await vi.waitFor(async () => {
      const held = await built.store.records.page(chatId, { limit: 100 });
      expect(held.entries).toHaveLength(seqs.length);
    });
    client.history(chatId);
    const page = await client.waitFor('chat.history', (e) => e.chatId === chatId);
    const read = page.entries.map((e) => (e as { seq: number }).seq);
    expect(read).toEqual(seqs);

    await client.close();
    await built.app.close();
    daemon.shutdown();
  });
});
