// What this server knows and does about a move (spec/11 § Moving the server).
// The same class serves the three lives a server can have in one: running
// normally and asked to move (`idle`), frozen and being copied (`frozen`), and
// arrived from a move and waiting for its hosts (`arrived`). The marker in the
// data folder says which, so a restart picks the same life up again.

import { randomUUID } from 'node:crypto';
import {
  SERVER_MOVE_LARGE_COPY_BYTES,
  SERVER_MOVE_STEPS,
  type AuthOkHost,
  type ServerEndpointRelay,
  type ServerMoveFrozen,
  type ServerMoveManifestEntry,
  type ServerMovePreflight,
  type ServerMoveProgressReport,
  type ServerMoveRecord,
  type ServerMoveStartRequest,
  type ServerMoveStep,
  type WireEvent,
} from '@patch/wire';
import { buildManifest, type Manifest } from '@patch/wire/server-move-files';
import { folderSize, readRange } from './manifest.js';
import { sealDatabases } from './seal.js';
import {
  annotateSource,
  clearEnded,
  writeEnded,
  readMarker,
  transition,
  type ArrivedMarker,
  type SourceMarker,
} from './marker.js';
import { join } from 'node:path';

export class MoveRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'MoveRefused';
  }
}

/** What the running server has to say and do for a move that the service cannot do alone. */
export interface MoveLifecycle {
  /** The data folder is marked frozen: restart, which comes up serving only the move. */
  freeze(): void;
  /** The move was abandoned and the marker is gone: restart as a server again. */
  resume(): void;
  /** The target has the data and has taken over: let go of the relay and stop for good. */
  release(): void;
}

/** The live parts of the server a move reads and calls, supplied when the server around it is built. */
export interface MoveHosts {
  roster(): AuthOkHost[];
  sendToHost(hostId: string, event: WireEvent): boolean;
  /** Hosts connected now; the reconnect step counts them back. */
  onlineHostIds(): string[];
  /** Tell every surface. */
  publish(record: ServerMoveRecord | null): void;
}

export interface MoveServiceOptions {
  dataDir: string;
  /** The relay this server is reached through; absent for a server reached by its own address. */
  relay?: { url: string; info(): ServerEndpointRelay; connected(): boolean };
  /** A service manager restarts this process when it exits for the move; without one nothing would bring it back. */
  managed: boolean;
  /** Salted hash of this machine's id; hosts reporting the same one run on this machine. */
  machineId?: string | undefined;
  /** The secrets key of every account folder, from the key store (the keys are not in the data folder). */
  keys: () => Record<string, string>;
  /** Whether this server publishes the release the target installs (`downloads/server-release/`). */
  releasePublished: () => boolean;
  lifecycle: MoveLifecycle;
  /** A move that ended before this life began (cancelled, failed), still shown to the person. */
  previous?: ServerMoveRecord | null;
  now?: () => number;
  newId?: () => string;
}

/** How long the target has, once asked, to install a server and ask for the data. */
const PREPARE_LIMIT_MS = 60 * 60 * 1000;

const keysAreOut = (host: string): string =>
  `${host} already had this server's data and keys. If you do not trust it, run \`patch-server pair --recover\` on the server's machine.`;

type Phase = 'idle' | 'freezing' | 'frozen' | 'handed-over' | 'arrived';

export function carriedConfig(relayUrl: string | undefined): Record<string, string> {
  return relayUrl ? { PATCH_RELAY_URL: relayUrl } : {};
}

function stepsAt(active: ServerMoveStep | null, failed = false): ServerMoveRecord['steps'] {
  const at = active === null ? SERVER_MOVE_STEPS.length : SERVER_MOVE_STEPS.indexOf(active);
  return SERVER_MOVE_STEPS.map((step, i) => ({
    step,
    status: i < at ? 'done' : i === at ? (failed ? 'failed' : 'active') : 'pending',
  }));
}

export class MoveService {
  private phase: Phase = 'idle';
  private current: ServerMoveRecord | null;
  private hosts: MoveHosts | null = null;
  private manifest: (Manifest & { byPath: Map<string, ServerMoveManifestEntry> }) | null = null;
  private readonly reconnected = new Set<string>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly marker: SourceMarker | ArrivedMarker | null;

  constructor(private readonly o: MoveServiceOptions) {
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
    const m = readMarker(o.dataDir);
    if (m?.role === 'incoming' || (m?.role === 'source' && m.state === 'handed-over')) {
      throw new Error(`a server in state ${m.role}:${m.state} does not run a move service`);
    }
    this.marker = m;
    this.current = o.previous ?? null;
    if (m?.role === 'source') {
      this.phase = 'frozen';
      this.current = this.recordFromMarker(m);
    } else if (m?.role === 'target') {
      this.phase = 'arrived';
      this.current = this.recordFromMarker(m);
    }
  }

  attach(hosts: MoveHosts): void {
    this.hosts = hosts;
  }

  /** The move a surface is shown: the one under way, or the last one that ended and has not been confirmed. */
  record(): ServerMoveRecord | null {
    const rec = this.current;
    const preparing = this.phase === 'idle' && rec?.state === 'running';
    if (preparing && this.now() - rec.startedAt > PREPARE_LIMIT_MS) {
      return this.end('failed', `${rec.targetName} was not ready for the server within an hour.`);
    }
    return rec;
  }

  private set(next: ServerMoveRecord | null): void {
    this.current = next ? { ...next, updatedAt: this.now() } : null;
    this.hosts?.publish(this.current);
  }

  private recordFromMarker(m: SourceMarker | ArrivedMarker): ServerMoveRecord {
    const at = this.now();
    const base = {
      moveId: m.moveId,
      targetHostId: m.targetHostId,
      targetName: m.targetName,
      startedAt: m.at,
      updatedAt: at,
    };
    if (m.role === 'target') {
      return {
        ...base,
        state: 'running',
        steps: stepsAt('reconnect'),
        cancellable: false,
        hosts: { expected: m.hosts.length, reconnected: 0 },
      };
    }
    return {
      ...base,
      state: 'running',
      steps: stepsAt(m.rootHash ? (m.state === 'handed-over' ? 'start' : 'copy') : 'stop'),
      cancellable: m.state === 'frozen',
      ...(m.files !== undefined && m.bytes !== undefined
        ? { copy: { files: m.files, filesDone: 0, bytes: m.bytes, bytesDone: 0 } }
        : {}),
    };
  }

  // ---- asking: the surface's side, on a running server ----------------------

  private targetRefusal(host: AuthOkHost): string | undefined {
    if (!host.online) return 'This host is offline.';
    return undefined;
  }

  private serverRefusal(): { code: string; message: string } | undefined {
    if (!this.o.relay) {
      return {
        code: 'not_relayed',
        message:
          'This server is reached by its own address, not through a relay, so it cannot be moved yet.',
      };
    }
    if (!this.o.relay.connected()) {
      return {
        code: 'relay_down',
        message:
          'This server is not connected to its relay right now, so hosts could not follow it.',
      };
    }
    if (!this.o.managed) {
      return {
        code: 'not_managed',
        message:
          'This server is not run by a service manager, so nothing would restart it for the move.',
      };
    }
    if (!this.o.releasePublished()) {
      return {
        code: 'no_release',
        message:
          'This server has no server release published, so the target has nothing to install.',
      };
    }
    return undefined;
  }

  async preflight(): Promise<ServerMovePreflight> {
    const { files, bytes } = await folderSize(this.o.dataDir);
    const refusal = this.serverRefusal();
    return {
      eligible: refusal === undefined,
      ...(refusal ? { reason: refusal.message } : {}),
      dataBytes: bytes,
      dataFiles: files,
      largeCopyBytes: SERVER_MOVE_LARGE_COPY_BYTES,
      targets: (this.hosts?.roster() ?? []).map((h) => {
        const reason = this.targetRefusal(h);
        return {
          hostId: h.hostId,
          name: h.host?.hostName ?? h.registeredName ?? h.hostId,
          online: h.online,
          eligible: reason === undefined,
          ...(reason ? { reason } : {}),
          ...(this.o.machineId !== undefined && h.host?.machineId === this.o.machineId
            ? { current: true as const }
            : {}),
        };
      }),
    };
  }

  async start(req: ServerMoveStartRequest): Promise<ServerMoveRecord> {
    if (this.phase !== 'idle' || this.record()?.state === 'running') {
      throw new MoveRefused(409, 'already_moving', 'A move is already under way.');
    }
    const refusal = this.serverRefusal();
    if (refusal) throw new MoveRefused(409, refusal.code, refusal.message);
    const host = this.hosts?.roster().find((h) => h.hostId === req.targetHostId);
    if (!host) throw new MoveRefused(404, 'unknown_host', `No host ${req.targetHostId}.`);
    const name = host.host?.hostName ?? host.registeredName ?? host.hostId;
    if (!host.online) throw new MoveRefused(409, 'host_offline', `${name} is offline.`);
    const { bytes } = await folderSize(this.o.dataDir);
    if (bytes >= SERVER_MOVE_LARGE_COPY_BYTES && req.confirmLargeCopy !== true) {
      throw new MoveRefused(409, 'large_copy_unconfirmed', 'The copy is large: confirm it first.', {
        bytes,
      });
    }
    const at = this.now();
    const moveId = this.newId();
    const sent = this.hosts?.sendToHost(host.hostId, {
      type: 'server.move.start',
      hostId: host.hostId,
      moveId,
    });
    if (!sent) throw new MoveRefused(409, 'host_offline', `${name} is offline.`);
    const record: ServerMoveRecord = {
      moveId,
      state: 'running',
      targetHostId: host.hostId,
      targetName: name,
      steps: stepsAt('install'),
      cancellable: true,
      startedAt: at,
      updatedAt: at,
    };
    clearEnded(this.o.dataDir);
    this.set(record);
    return record;
  }

  /** Abandon the move: a surface's Cancel, or the target giving up. Before the hand-over only. */
  end(state: 'cancelled' | 'failed', reason: string): ServerMoveRecord {
    const rec = this.current;
    const frozen = this.phase === 'frozen';
    if (!rec || (rec.state !== 'running' && !frozen)) {
      throw new MoveRefused(404, 'no_move', 'There is no move under way.');
    }
    if (!rec.cancellable || this.phase === 'handed-over' || this.phase === 'arrived') {
      throw new MoveRefused(
        409,
        'not_cancellable',
        'The data has been handed to the new server: it is too late to cancel.',
      );
    }
    const failedStep = SERVER_MOVE_STEPS.find(
      (s) => rec.steps.find((x) => x.step === s)?.status === 'active',
    );
    const m = readMarker(this.o.dataDir);
    const ended: ServerMoveRecord = {
      ...rec,
      state,
      cancellable: false,
      reason:
        m?.role === 'source' && m.keysTaken ? `${reason} ${keysAreOut(rec.targetName)}` : reason,
      steps: stepsAt(failedStep ?? null, state === 'failed'),
    };
    if (this.phase === 'freezing') {
      throw new MoveRefused(
        409,
        'frozen',
        'The server is stopping for the move; try again in a moment.',
      );
    }
    if (this.phase === 'frozen') {
      transition(this.o.dataDir, null);
      this.phase = 'idle';
      this.current = { ...ended, updatedAt: this.now() };
      writeEnded(this.o.dataDir, this.current);
      this.o.lifecycle.resume();
      return this.current;
    }
    this.set(ended);
    return ended;
  }

  /** A recovery ends the move under way, unless this server is the one that arrived by it. */
  endForRecovery(): void {
    if (this.phase !== 'arrived' && this.record()?.state === 'running') {
      this.end('cancelled', 'This server was recovered.');
    }
  }

  /** The person has seen how it ended. A move that arrived is closed for good. */
  confirm(): void {
    const rec = this.current;
    if (!rec || (rec.state === 'running' && this.phase !== 'arrived')) {
      throw new MoveRefused(404, 'no_move', 'There is no finished move to confirm.');
    }
    if (this.phase === 'arrived') {
      transition(this.o.dataDir, null);
      this.phase = 'idle';
    }
    clearEnded(this.o.dataDir);
    this.set(null);
  }

  // ---- the target host's side -----------------------------------------------

  private moveFor(moveId: string, hostId: string): ServerMoveRecord {
    const rec = this.record();
    if (!rec || rec.moveId !== moveId || rec.targetHostId !== hostId || rec.state !== 'running') {
      throw new MoveRefused(404, 'unknown_move', 'That move is not under way.');
    }
    return rec;
  }

  /** The target gives up on its own move. */
  abort(moveId: string, hostId: string, reason: string): ServerMoveRecord {
    this.moveFor(moveId, hostId);
    return this.end('failed', reason);
  }

  /**
   * The target has the server installed and asks for the data. On a running
   * server this stops it and answers `null` (ask again); frozen, it answers
   * with the facts of the copy once the manifest is ready, else `null`.
   */
  freeze(moveId: string, hostId: string): ServerMoveFrozen | null {
    const rec = this.moveFor(moveId, hostId);
    if (this.phase === 'idle') {
      const hosts = this.hosts?.onlineHostIds() ?? [];
      const relay = this.o.relay;
      if (!relay)
        throw new MoveRefused(409, 'not_relayed', 'This server is not reached through a relay.');
      for (const h of this.hosts?.roster() ?? []) {
        if (h.online) {
          this.hosts?.sendToHost(h.hostId, {
            type: 'server.endpoint',
            hostId: h.hostId,
            relay: relay.info(),
          });
        }
      }
      transition(this.o.dataDir, {
        role: 'source',
        state: 'frozen',
        moveId,
        hosts,
        targetHostId: rec.targetHostId,
        targetName: rec.targetName,
        at: rec.startedAt,
      });
      this.phase = 'freezing';
      this.set({ ...rec, steps: stepsAt('stop') });
      this.o.lifecycle.freeze();
      return null;
    }
    if (!this.manifest || this.phase !== 'frozen') return null;
    return {
      moveId,
      rootHash: this.manifest.rootHash,
      files: this.manifest.files,
      bytes: this.manifest.bytes,
      config: carriedConfig(this.o.relay?.url),
      hosts: (this.marker as SourceMarker).hosts,
    };
  }

  /** Frozen and nothing else running: hash the folder, and record what it came to. */
  async begin(): Promise<void> {
    if (this.phase !== 'frozen') return;
    const m = readMarker(this.o.dataDir) as SourceMarker;
    sealDatabases(this.o.dataDir);
    const manifest = await buildManifest(this.o.dataDir, carriedConfig(this.o.relay?.url));
    if (m.rootHash !== undefined && m.rootHash !== manifest.rootHash) {
      this.set({
        ...(this.current as ServerMoveRecord),
        state: 'failed',
        reason:
          'The data folder changed while the server was stopped, so it cannot be copied safely. Cancel to start the server again.',
        steps: stepsAt('stop', true),
      });
      return;
    }
    annotateSource(this.o.dataDir, {
      rootHash: manifest.rootHash,
      files: manifest.files,
      bytes: manifest.bytes,
    });
    this.manifest = { ...manifest, byPath: new Map(manifest.entries.map((e) => [e.path, e])) };
    this.phase = 'frozen';
    this.set({
      ...(this.current as ServerMoveRecord),
      steps: stepsAt('copy'),
      copy: { files: manifest.files, filesDone: 0, bytes: manifest.bytes, bytesDone: 0 },
    });
  }

  private frozenFor(
    moveId: string,
    hostId: string,
  ): Manifest & { byPath: Map<string, ServerMoveManifestEntry> } {
    this.moveFor(moveId, hostId);
    if (this.phase !== 'frozen' || !this.manifest) {
      throw new MoveRefused(409, 'not_frozen', 'The server is not stopped for this move.');
    }
    return this.manifest;
  }

  manifestPage(
    moveId: string,
    hostId: string,
    after: number,
    limit: number,
  ): { entries: ServerMoveManifestEntry[]; next: number | null } {
    const m = this.frozenFor(moveId, hostId);
    const entries = m.entries.slice(after, after + limit);
    const end = after + entries.length;
    return { entries, next: end < m.entries.length ? end : null };
  }

  async chunk(
    moveId: string,
    hostId: string,
    path: string,
    offset: number,
    length: number,
  ): Promise<Buffer> {
    const entry = this.frozenFor(moveId, hostId).byPath.get(path);
    if (!entry || entry.dir)
      throw new MoveRefused(404, 'unknown_move', `${path} is not in the manifest.`);
    return readRange(
      join(this.o.dataDir, path),
      offset,
      Math.max(0, Math.min(length, entry.size - offset)),
    );
  }

  /** The keys the data folder no longer carries, for the target to import and check before it commits. */
  keys(moveId: string, hostId: string): { keys: Record<string, string> } {
    this.frozenFor(moveId, hostId);
    annotateSource(this.o.dataDir, { keysTaken: true });
    return { keys: this.o.keys() };
  }

  progress(hostId: string, report: ServerMoveProgressReport): void {
    const rec = this.moveFor(report.moveId, hostId);
    if (!rec.copy) return;
    this.set({ ...rec, copy: { ...rec.copy, ...report.copy } });
  }

  /** The target holds a copy it has checked against `rootHash`. The server's last word before it stops: handed over, for good. */
  commit(moveId: string, hostId: string, rootHash: string): { moveId: string; rootHash: string } {
    const rec = this.current;
    const m = readMarker(this.o.dataDir);
    if (
      m?.role === 'source' &&
      m.state === 'handed-over' &&
      m.moveId === moveId &&
      m.targetHostId === hostId
    ) {
      if (m.rootHash !== rootHash)
        throw new MoveRefused(409, 'frozen', 'That is not the copy that was made.');
      return { moveId, rootHash };
    }
    const manifest = this.frozenFor(moveId, hostId);
    if (m?.role !== 'source' || !m.keysTaken) {
      throw new MoveRefused(
        409,
        'keys_not_taken',
        'This host did not take the secrets key, so the new server could not read its secrets. It needs updating.',
      );
    }
    if (manifest.rootHash !== rootHash) {
      throw new MoveRefused(409, 'frozen', 'The copy does not match the data folder it came from.');
    }
    transition(this.o.dataDir, { ...m, state: 'handed-over', at: this.now() });
    this.phase = 'handed-over';
    this.set({ ...(rec as ServerMoveRecord), cancellable: false, steps: stepsAt('start') });
    return { moveId, rootHash };
  }

  /** The target holds its receipt: the server stops holding the relay and stops, once `stop` is called (after the answer has gone). */
  release(moveId: string, hostId: string): { stop: () => void } {
    if (this.phase !== 'handed-over')
      throw new MoveRefused(409, 'not_frozen', 'This server has not handed over.');
    this.moveFor(moveId, hostId);
    return { stop: () => this.o.lifecycle.release() };
  }

  // ---- arrival: the new server counts its hosts back ------------------------

  hostConnected(hostId: string): void {
    const m = this.marker;
    if (this.phase !== 'arrived' || m?.role !== 'target' || !m.hosts.includes(hostId)) return;
    if (this.reconnected.has(hostId)) return;
    this.reconnected.add(hostId);
    const rec = this.current as ServerMoveRecord;
    const all = this.reconnected.size >= m.hosts.length;
    this.set({
      ...rec,
      state: all ? 'done' : 'running',
      steps: stepsAt(all ? null : 'reconnect'),
      hosts: { expected: m.hosts.length, reconnected: this.reconnected.size },
    });
  }
}
