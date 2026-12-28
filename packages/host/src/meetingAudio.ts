// The clips of a meeting's audio the host holds (spec/07 § Meetings: nothing said is lost). A surface keeps a clip
// until the host has it; the host has it once it is on this disk, and reads it from there. It leaves the disk when its
// words are in the meeting's record, or it held no speech. Each clip is one file written whole and moved into place,
// so a kill leaves it there or not there; one unreadable file costs that clip and nothing else.

import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export type Lane = 'mic' | 'system';

export interface StoredClip {
  /** The chat it belongs to, as the surface named it: the folder's own name is only a safe spelling of it. */
  chatId: string;
  capture: string;
  /** Where it falls in the meeting (ms of meeting time), fixed when the host received it and never worked out again. */
  at: number;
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

/** Which lane a held clip's file is for. */
export const laneOfFile = (name: string): Lane => (name.includes('.system.') ? 'system' : 'mic');

export class MeetingAudioStore {
  constructor(
    private readonly root: string,
    /** A file that cannot be read is said once here; its clip is not read. */
    private readonly unreadable: (file: string, err: Error) => void,
  ) {}

  private dir(chatId: string): string {
    return join(this.root, `${safe(chatId)}.audio`);
  }

  static nameOf(c: { capture: string; source: Lane; seq: number }): string {
    return fileName(c);
  }

  /**
   * Throws when the clip could not be written: the surface is then not told it is held. The file is on the disk, not
   * in a cache, before this returns: the surface deletes its own copy on the strength of it.
   */
  async put(chatId: string, clip: StoredClip): Promise<void> {
    const dir = this.dir(chatId);
    await mkdir(dir, { recursive: true });
    const { wav, ...meta } = clip;
    const head = Buffer.from(JSON.stringify(meta));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(head.length);
    const file = join(dir, fileName(clip));
    const tmp = `${file}.tmp`;
    const f = await open(tmp, 'w');
    try {
      await f.writeFile(Buffer.concat([len, head, wav]));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(tmp, file);
    const d = await open(dir, 'r');
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  }

  /** The names of the clips held for the chat, in the order they were numbered; no audio is read. */
  async names(chatId: string): Promise<string[]> {
    try {
      return (await readdir(this.dir(chatId))).filter((n) => n.endsWith('.clip')).sort();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  /** One clip, read when its turn comes. An unreadable file is said and gives undefined: that clip alone is lost to reading. */
  async read(chatId: string, name: string): Promise<StoredClip | undefined> {
    const file = join(this.dir(chatId), name);
    try {
      const raw = await readFile(file);
      const n = raw.readUInt32BE(0);
      const meta = JSON.parse(raw.subarray(4, 4 + n).toString('utf8')) as Meta;
      return { ...meta, wav: raw.subarray(4 + n) };
    } catch (err) {
      this.unreadable(file, err as Error);
      return undefined;
    }
  }

  async remove(chatId: string, name: string): Promise<void> {
    await rm(join(this.dir(chatId), name), { force: true });
  }

  async removeAll(chatId: string): Promise<void> {
    await rm(this.dir(chatId), { recursive: true, force: true });
  }

  /** Files a kill left half written; they were never receipted, so the surface still holds those clips. */
  async sweep(chatId: string): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.dir(chatId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    await Promise.all(
      names
        .filter((n) => n.endsWith('.tmp'))
        .map((n) => rm(join(this.dir(chatId), n), { force: true })),
    );
  }

  /** The chats that hold clips, by the id each clip names (a folder's name is only a safe spelling of it). */
  async chats(): Promise<string[]> {
    let dirs: string[];
    try {
      dirs = (await readdir(this.root)).filter((n) => n.endsWith('.audio'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: string[] = [];
    for (const d of dirs) {
      const dir = join(this.root, d);
      const files = (await readdir(dir)).filter((n) => n.endsWith('.clip')).sort();
      let id: string | undefined;
      for (const name of files) {
        try {
          const raw = await readFile(join(dir, name));
          id = (JSON.parse(raw.subarray(4, 4 + raw.readUInt32BE(0)).toString('utf8')) as Meta)
            .chatId;
          if (id) break;
        } catch (err) {
          this.unreadable(join(dir, name), err as Error);
        }
      }
      if (id) out.push(id);
    }
    return out;
  }
}
