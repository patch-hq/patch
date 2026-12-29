// The record of a move kept in the data folder itself (spec/11 § Moving the
// server). It is what a restart reads to know whether this folder may run: a
// folder that is frozen only serves its own copy, a folder that has handed over
// never runs again, and a copy that arrived is trusted only with the target's
// receipt. Every change is a legal step of one state machine, written so a
// crash leaves the old state or the new one.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ServerMoveRecord } from '@patch/wire';
import {
  IncomingMarker,
  MARKER_FILE,
  Receipt,
  receiptPath,
  writeDurably,
} from '@patch/wire/server-move-files';
export { MARKER_FILE, receiptPath, writeDurably };

const Common = { moveId: z.string().min(1), hosts: z.array(z.string()) };

/** The server that is moving away: frozen while its copy is pulled, handed over once the target verified it. */
const SourceMarker = z
  .object({
    ...Common,
    role: z.literal('source'),
    state: z.enum(['frozen', 'handed-over']),
    targetHostId: z.string().min(1),
    targetName: z.string().min(1),
    /** Absent until the manifest of the frozen folder has been computed. */
    rootHash: z.string().length(64).optional(),
    files: z.number().int().nonnegative().optional(),
    bytes: z.number().int().nonnegative().optional(),
    /** The target has taken the keys; a hand-over without them would leave it unable to read its secrets. */
    keysTaken: z.literal(true).optional(),
    at: z.number().int(),
  })
  .strict();

/** The server that took over, until the person confirms the move. */
const ArrivedMarker = z
  .object({
    ...Common,
    role: z.literal('target'),
    state: z.literal('arrived'),
    targetHostId: z.string().min(1),
    targetName: z.string().min(1),
    at: z.number().int(),
  })
  .strict();

export const Marker = z.union([SourceMarker, IncomingMarker, ArrivedMarker]);
export type Marker = z.infer<typeof Marker>;
export type SourceMarker = z.infer<typeof SourceMarker>;
export type ArrivedMarker = z.infer<typeof ArrivedMarker>;

export class IllegalMoveTransition extends Error {
  constructor(from: string, to: string) {
    super(`a server move cannot go from ${from} to ${to}`);
    this.name = 'IllegalMoveTransition';
  }
}

/** The legal steps; anything else throws, because a state the code did not expect is data it must not touch. */
const NEXT: Record<string, readonly string[]> = {
  none: ['source:frozen'],
  'source:frozen': ['none', 'source:handed-over'],
  'source:handed-over': ['none'],
  'incoming:frozen': ['target:arrived'],
  'target:arrived': ['none'],
};

const label = (m: Marker | null): string => (m ? `${m.role}:${m.state}` : 'none');

export const markerPath = (dataDir: string): string => join(dataDir, MARKER_FILE);

/** The marker in the folder, or null for a folder that is not part of a move. A marker that cannot be read stops the server. */
export function readMarker(dataDir: string): Marker | null {
  const path = markerPath(dataDir);
  if (!existsSync(path)) return null;
  const parsed = Marker.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success) {
    throw new Error(
      `${path} is not a server-move record (${parsed.error.issues[0]?.message}). Refusing to start: this folder may be mid-move.`,
    );
  }
  return parsed.data;
}

/** Move the folder to `next` (null removes the marker), if that is a legal step from where it is. */
export function transition(dataDir: string, next: Marker | null): void {
  const from = label(readMarker(dataDir));
  const to = label(next);
  if (!NEXT[from]?.includes(to)) throw new IllegalMoveTransition(from, to);
  if (next === null) {
    rmSync(markerPath(dataDir), { force: true });
    return;
  }
  writeDurably(markerPath(dataDir), `${JSON.stringify(Marker.parse(next))}\n`);
}

/** Add facts to the current source marker without changing its state (the manifest, once computed; the keys, once taken). */
export function annotateSource(
  dataDir: string,
  facts: Partial<Pick<SourceMarker, 'rootHash' | 'files' | 'bytes' | 'keysTaken'>>,
): SourceMarker {
  const current = readMarker(dataDir);
  if (current?.role !== 'source' || current.state !== 'frozen') {
    throw new IllegalMoveTransition(label(current), 'source:frozen');
  }
  const next = { ...current, ...facts };
  writeDurably(markerPath(dataDir), `${JSON.stringify(SourceMarker.parse(next))}\n`);
  return next;
}

export function readReceipt(dataDir: string): Receipt | null {
  const path = receiptPath(dataDir);
  if (!existsSync(path)) return null;
  return Receipt.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function writeReceipt(dataDir: string, receipt: Receipt): void {
  writeDurably(receiptPath(dataDir), `${JSON.stringify(Receipt.parse(receipt))}\n`);
}

export function clearReceipt(dataDir: string): void {
  rmSync(receiptPath(dataDir), { force: true });
}

/** What a starting server does with its folder, read from the marker. */
export type Boot =
  | { kind: 'run' }
  | { kind: 'frozen' }
  /** Handed over: exit cleanly so no service manager restarts it. */
  | { kind: 'handed-over'; message: string }
  /** A copy that was never confirmed whole: stop loudly. */
  | { kind: 'refused'; message: string };

/**
 * The one decision at start. A copy with its receipt becomes the arrived
 * server (the marker is rewritten, the receipt used up); a copy without one is
 * refused.
 */
export function decideBoot(dataDir: string, now: () => number = Date.now): Boot {
  const m = readMarker(dataDir);
  if (m?.role === 'source') {
    return m.state === 'frozen'
      ? { kind: 'frozen' }
      : {
          kind: 'handed-over',
          message: `this server handed over to ${m.targetName} (move ${m.moveId}) and does not run again. If that server never started, \`patch-server move --reclaim\` puts this one back.`,
        };
  }
  if (m?.role === 'incoming') {
    const receipt = readReceipt(dataDir);
    if (receipt?.moveId !== m.moveId || receipt.rootHash !== m.rootHash) {
      return {
        kind: 'refused',
        message: `this data folder is the copy of a move (${m.moveId}) that was never confirmed whole: there is no matching receipt beside it. Start the move again from the old server.`,
      };
    }
    transition(dataDir, {
      role: 'target',
      state: 'arrived',
      moveId: m.moveId,
      hosts: m.hosts,
      targetHostId: m.targetHostId,
      targetName: m.targetName,
      at: now(),
    });
    clearReceipt(dataDir);
  }
  return { kind: 'run' };
}

const ENDED_FILE = 'server-move-ended.json';

/** A move that ended without moving, kept so the screen can say how once the server has restarted. */
export function writeEnded(dataDir: string, record: ServerMoveRecord): void {
  writeDurably(join(dataDir, ENDED_FILE), `${JSON.stringify(ServerMoveRecord.parse(record))}\n`);
}

export function readEnded(dataDir: string): ServerMoveRecord | null {
  const path = join(dataDir, ENDED_FILE);
  return existsSync(path) ? ServerMoveRecord.parse(JSON.parse(readFileSync(path, 'utf8'))) : null;
}

export function clearEnded(dataDir: string): void {
  rmSync(join(dataDir, ENDED_FILE), { force: true });
}
