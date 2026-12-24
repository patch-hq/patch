// The clips of a meeting's audio the host holds (spec/07 § Meetings: nothing said is lost). A surface keeps a clip
// until the host has it; the host has it once it is on this disk, and reads it from there. It leaves the disk when its
// words are in the meeting's record, or it held no speech. Each clip is one file written whole and moved into place,
// so a kill leaves it there or not there; one unreadable file costs that clip and nothing else.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Lane = 'mic' | 'system';

export interface StoredClip {
  capture: string;
  source: Lane;
  seq: number;
  capturedAt: number;
  speakerName?: string;
  device?: string;
  wav: Buffer;
}

type Meta = Omit<StoredClip, 'wav'>;

/** Inclusive ranges of clip numbers, ascending and apart. */
export type Ranges = [number, number][];

export const laneKey = (capture: string, source: Lane): string => `${capture}/${source}`;

export function hasSeq(ranges: Ranges | undefined, seq: number): boolean {
  return ranges?.some(([a, b]) => seq >= a && seq <= b) ?? false;
}

/** `ranges` with `seq` in it, joined to its neighbours. */
export function addSeq(ranges: Ranges | undefined, seq: number): Ranges {
  const all = [...(ranges ?? []), [seq, seq] as [number, number]].sort((x, y) => x[0] - y[0]);
  const out: Ranges = [];
  for (const [a, b] of all) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const safe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_');
const fileName = (c: { capture: string; source: Lane; seq: number }): string =>
  `${safe(c.capture)}.${c.source}.${String(c.seq).padStart(8, '0')}.clip`;

export class MeetingAudioStore {
  constructor(
    private readonly root: string,
    /** A file that cannot be read is said once here; its clip is not read. */
    private readonly unreadable: (file: string, err: Error) => void,
  ) {}

  private dir(chatId: string): string {
    return join(this.root, `${safe(chatId)}.audio`);
  }

  /** Throws when the clip could not be written: the surface is then not told it is held. */
  put(chatId: string, clip: StoredClip): void {
    const dir = this.dir(chatId);
    mkdirSync(dir, { recursive: true });
    const { wav, ...meta } = clip;
    const head = Buffer.from(JSON.stringify(meta));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(head.length);
    const file = join(dir, fileName(clip));
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, Buffer.concat([len, head, wav]));
    renameSync(tmp, file);
  }

  /** Every clip held for the chat, oldest capture first. */
  list(chatId: string): StoredClip[] {
    const dir = this.dir(chatId);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const clips: StoredClip[] = [];
    for (const name of names.filter((n) => n.endsWith('.clip'))) {
      try {
        const raw = readFileSync(join(dir, name));
        const n = raw.readUInt32BE(0);
        const meta = JSON.parse(raw.subarray(4, 4 + n).toString('utf8')) as Meta;
        clips.push({ ...meta, wav: raw.subarray(4 + n) });
      } catch (err) {
        this.unreadable(join(dir, name), err as Error);
      }
    }
    return clips.sort((a, b) => a.capturedAt - b.capturedAt || a.seq - b.seq);
  }

  remove(chatId: string, clip: { capture: string; source: Lane; seq: number }): void {
    rmSync(join(this.dir(chatId), fileName(clip)), { force: true });
  }

  removeAll(chatId: string): void {
    rmSync(this.dir(chatId), { recursive: true, force: true });
  }

  /** Chats that hold clips, for taking them up when the host starts. */
  chats(): string[] {
    try {
      return readdirSync(this.root)
        .filter((n) => n.endsWith('.audio'))
        .map((n) => n.slice(0, -'.audio'.length));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }
}
