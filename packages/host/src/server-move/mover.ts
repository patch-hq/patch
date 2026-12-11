// This host taking a server over (spec/11 § Moving the server). The server asks
// (`server.move.start`); from there the host runs the move itself, over the
// link's HTTP side, and writes down where it has got to so a crash or a restart
// carries on rather than starts again:
//
//   prepare   install the server release here, started by nothing
//   freeze    ask the old server to stop and hash its folder
//   copy      pull the folder into data.partial, checking every file
//   verify    hash data.partial the way the old server hashed its folder
//   commit    the old server hands over for good (it keeps the relay until released)
//   start     data.partial becomes data, the old server lets go, this one starts
//
// Anything that goes wrong before commit discards the copy and tells the old
// server, which starts again where it was. After commit nothing is discarded.

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { ServerMoveFrozen, ServerMoveKeys } from '@patch/wire';
import {
  MARKER_FILE,
  buildManifest,
  receiptPath,
  writeDurably,
  type IncomingMarker,
  type Receipt,
} from '@patch/wire/server-move-files';
import { z } from 'zod';
import { MoveEnded, type ServerCall } from './call.js';
import { pullData } from './pull.js';

export interface ServerInstaller {
  /** Install the release the old server publishes into `home`: prepared, not started. */
  prepare(o: { home: string }): Promise<void>;
  /** Keep the secrets keys the data folder does not carry, once each decrypts its account's secrets in `dataDir`; throws when one does not. */
  importKeys(o: { home: string; dataDir: string; keys: Record<string, string> }): Promise<void>;
  /** Apply `config` to the prepared server's settings, start it and wait until it answers. */
  start(o: { home: string; config: Record<string, string> }): Promise<void>;
}

export interface MoverDeps {
  hostId: string;
  hostName: string;
  patchHome: string;
  /** The install home the server is made in. */
  home: string;
  call: ServerCall;
  installer: ServerInstaller;
  logger: Logger;
  now?: () => number;
  /** How long the freeze may take: the old server hashes its whole folder. */
  freezeTimeoutMs?: number;
  /** How often to ask whether the freeze is done. */
  freezePollMs?: number;
  /** How often progress is reported. */
  progressMs?: number;
  /** Files in flight (tests lower it). */
  concurrency?: number;
}

const Phase = z.enum(['preparing', 'prepared', 'frozen', 'copied', 'committed']);
const State = z
  .object({ moveId: z.string().min(1), phase: Phase, frozen: ServerMoveFrozen.optional() })
  .strict();
type State = z.infer<typeof State>;

const STATE_FILE = 'server-move-host.json';

export class ServerMover {
  private running: Promise<void> | null = null;

  constructor(private readonly d: MoverDeps) {}

  private get statePath(): string {
    return join(this.d.patchHome, STATE_FILE);
  }
  private get dataDir(): string {
    return join(this.d.home, 'data');
  }
  private get partialDir(): string {
    return join(this.d.home, 'data.partial');
  }

  private load(): State | null {
    return existsSync(this.statePath)
      ? State.parse(JSON.parse(readFileSync(this.statePath, 'utf8')))
      : null;
  }
  private save(state: State): void {
    writeDurably(this.statePath, `${JSON.stringify(state)}\n`);
  }

  /** Carry on a move this host was in the middle of when it stopped. */
  resume(): Promise<void> {
    const state = this.load();
    return state ? this.run(state.moveId) : Promise.resolve();
  }

  /** Run the move to its end. Resolves when it is over, whichever way; one move at a time. */
  run(moveId: string): Promise<void> {
    if (this.running) return this.running;
    const attempt = this.go(moveId).finally(() => {
      this.running = null;
    });
    this.running = attempt;
    return attempt;
  }

  private async go(moveId: string): Promise<void> {
    const { logger } = this.d;
    const saved = this.load();
    let state: State = saved?.moveId === moveId ? saved : { moveId, phase: 'preparing' };
    try {
      if (state.phase !== 'committed') await this.beforeCommit(state, (s) => (state = s));
      await this.afterCommit(state);
    } catch (err) {
      if (state.phase === 'committed') {
        logger.error(
          { err, moveId },
          'server move: the copy is committed but the server did not start; run the move again to retry the start',
        );
        return;
      }
      if (err instanceof MoveEnded) {
        logger.warn({ moveId, code: err.code }, 'server move: the server ended the move');
        await this.discard();
        return;
      }
      logger.error(
        { err, moveId },
        'server move: failed before the hand-over; discarding the copy',
      );
      await this.discard();
      await this.d
        .call('/api/server-move/abort', {
          method: 'POST',
          body: { moveId, reason: (err as Error).message },
        })
        .catch(() => undefined);
    }
  }

  private async discard(): Promise<void> {
    await rm(this.partialDir, { recursive: true, force: true });
    await rm(this.statePath, { force: true });
  }

  private async refuseIfBusy(): Promise<void> {
    const present = await readdir(this.dataDir).catch(() => []);
    if (present.length > 0) {
      throw new Error(
        `${this.dataDir} already holds a server's data, so this host will not install a server over it.`,
      );
    }
  }

  private async beforeCommit(initial: State, set: (s: State) => void): Promise<void> {
    const { call, installer } = this.d;
    let state = initial;
    const advance = (next: State): void => {
      state = next;
      set(next);
      this.save(next);
    };
    if (state.phase === 'preparing') {
      await this.refuseIfBusy();
      await installer.prepare({ home: this.d.home });
      advance({ ...state, phase: 'prepared' });
    }
    if (state.phase === 'prepared') {
      advance({ ...state, phase: 'frozen', frozen: await this.freeze(state.moveId) });
    }
    const frozen = state.frozen as ServerMoveFrozen;
    if (state.phase === 'frozen') {
      await this.copy(state.moveId, frozen);
      const mine = await buildManifest(this.partialDir, frozen.config);
      if (mine.rootHash !== frozen.rootHash) {
        throw new Error(
          'The copy does not hash to the same value as the original folder, so it was not trusted.',
        );
      }
      const marker: IncomingMarker = {
        moveId: state.moveId,
        hosts: frozen.hosts,
        role: 'incoming',
        state: 'frozen',
        rootHash: frozen.rootHash,
        targetHostId: this.d.hostId,
        targetName: this.d.hostName,
        at: (this.d.now ?? Date.now)(),
      };
      writeDurably(join(this.partialDir, MARKER_FILE), `${JSON.stringify(marker)}\n`);
      const receipt: Receipt = { moveId: state.moveId, rootHash: frozen.rootHash };
      writeDurably(receiptPath(this.dataDir), `${JSON.stringify(receipt)}\n`);
      advance({ ...state, phase: 'copied' });
    }
    // Taken fresh each time this is reached: a restarted frozen server has to hear that they were.
    const keysRes = await call(
      `/api/server-move/keys?${new URLSearchParams({ moveId: state.moveId })}`,
    );
    if (!keysRes.ok)
      throw new Error(`the old server would not give up its keys: HTTP ${keysRes.status}`);
    const { keys } = ServerMoveKeys.parse(await keysRes.json());
    await installer.importKeys({ home: this.d.home, dataDir: this.partialDir, keys });
    const res = await call('/api/server-move/commit', {
      method: 'POST',
      body: { moveId: state.moveId, rootHash: frozen.rootHash },
    });
    if (!res.ok) throw new Error(`the old server would not hand over: HTTP ${res.status}`);
    advance({ ...state, phase: 'committed' });
  }

  private async freeze(moveId: string): Promise<ServerMoveFrozen> {
    const deadline = Date.now() + (this.d.freezeTimeoutMs ?? 60 * 60_000);
    for (;;) {
      const res = await this.d.call('/api/server-move/freeze', {
        method: 'POST',
        body: { moveId },
      });
      if (res.status === 200) return ServerMoveFrozen.parse(await res.json());
      if (res.status !== 202) throw new Error(`the old server refused to stop: HTTP ${res.status}`);
      if (Date.now() > deadline) throw new Error('the old server did not finish stopping in time');
      await new Promise((r) => setTimeout(r, this.d.freezePollMs ?? 1000));
    }
  }

  private async copy(moveId: string, frozen: ServerMoveFrozen): Promise<void> {
    let last = 0;
    const report = async (done: { files: number; bytes: number }, force = false): Promise<void> => {
      const at = Date.now();
      if (!force && at - last < (this.d.progressMs ?? 1000)) return;
      last = at;
      // The next chunk the server refuses says the move is over; a missed report only makes the bar late.
      await this.d
        .call('/api/server-move/progress', {
          method: 'POST',
          body: { moveId, copy: { filesDone: done.files, bytesDone: done.bytes } },
        })
        .catch((err: unknown) =>
          this.d.logger.debug({ err }, 'server move: progress not reported'),
        );
    };
    const pending = new Set<Promise<void>>();
    await pullData({
      call: this.d.call,
      moveId,
      partialDir: this.partialDir,
      ...(this.d.concurrency !== undefined ? { concurrency: this.d.concurrency } : {}),
      onProgress: (done) => {
        const p = report(done).finally(() => pending.delete(p));
        pending.add(p);
      },
    });
    await Promise.all(pending);
    await report({ files: frozen.files, bytes: frozen.bytes }, true);
  }

  private async afterCommit(state: State): Promise<void> {
    const frozen = state.frozen as ServerMoveFrozen;
    await this.d
      .call('/api/server-move/release', {
        method: 'POST',
        body: { moveId: state.moveId },
        once: true,
      })
      .catch((err: unknown) => {
        this.d.logger.warn(
          { err },
          'server move: the old server could not be told to let go; starting anyway',
        );
      });
    if (existsSync(this.partialDir)) {
      await rmdir(this.dataDir).catch(() => undefined);
      await mkdir(this.d.home, { recursive: true });
      await rename(this.partialDir, this.dataDir);
    }
    await this.d.installer.start({ home: this.d.home, config: frozen.config });
    await rm(this.statePath, { force: true });
  }
}
