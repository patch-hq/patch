// The meeting audio this browser holds until the host has it (spec/07 § Meetings: nothing said is lost). One record
// per clip, the WAV exactly as it is sent, kept in IndexedDB beside a small record of facts about it, so the page can
// count and list what it holds without loading any audio. A closed or crashed tab loses only the clip being made. A clip goes only when the host's receipt for it arrives, or the person discards it; it never expires.

const DB_NAME = 'patch-meeting-audio';
const CLIPS = 'clips';
const FACTS = 'facts';

export type Lane = 'mic' | 'system';

/** What is known of a held clip without its audio. */
export interface ClipFacts {
  key: string;
  accountId: string;
  chatId: string;
  /** One run of this surface's microphone: the numbers of its clips are its own. */
  capture: string;
  source: Lane;
  seq: number;
  capturedAt: number;
  speakerName?: string;
  device: string;
  seconds: number;
}

export interface HeldClip extends Omit<ClipFacts, 'key' | 'seconds'> {
  /** The WAV as it is sent. */
  audioBase64: string;
}

export const clipKey = (c: Pick<HeldClip, 'chatId' | 'capture' | 'source' | 'seq'>): string =>
  `${c.chatId}\0${c.capture}\0${c.source}\0${String(c.seq).padStart(10, '0')}`;

/** Seconds of 16 kHz mono PCM16 in a clip (44-byte WAV header). */
export const clipSeconds = (c: Pick<HeldClip, 'audioBase64'>): number =>
  Math.max(0, (c.audioBase64.length * 3) / 4 - 44) / 2 / 16000;

let opened: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CLIPS)) db.createObjectStore(CLIPS);
      if (!db.objectStoreNames.contains(FACTS)) db.createObjectStore(FACTS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('meeting audio storage unavailable'));
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  op: (clips: IDBObjectStore, facts: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([CLIPS, FACTS], mode);
    const req = op(tx.objectStore(CLIPS), tx.objectStore(FACTS));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error('meeting audio storage failed'));
    tx.onabort = () => reject(tx.error ?? new Error('meeting audio storage aborted'));
  });
}

export const meetingClipStore = {
  /** Rejects when the browser will not keep it (storage full): the caller says so. Audio and facts go in together or not at all. */
  async put(clip: HeldClip): Promise<void> {
    const { audioBase64, ...rest } = clip;
    const key = clipKey(clip);
    const facts: ClipFacts = { ...rest, key, seconds: clipSeconds(clip) };
    await run('readwrite', (c, f) => {
      f.put(facts, key);
      return c.put(audioBase64, key);
    });
  },
  /** The facts of every clip of every account in this browser, oldest capture first. No audio is read. */
  async facts(): Promise<ClipFacts[]> {
    const all = (await run('readonly', (_c, f) => f.getAll())) as ClipFacts[];
    return all.sort((a, b) => a.capturedAt - b.capturedAt || a.seq - b.seq);
  },
  /** One clip's audio, read to send it; undefined when another tab has already let it go. */
  async audio(key: string): Promise<string | undefined> {
    return (await run('readonly', (c) => c.get(key))) as string | undefined;
  },
  async remove(clip: Pick<ClipFacts, 'key'>): Promise<void> {
    await run('readwrite', (c, f) => {
      f.delete(clip.key);
      return c.delete(clip.key);
    });
  },
  async clear(): Promise<void> {
    await run('readwrite', (c, f) => {
      f.clear();
      return c.clear();
    });
  },
};
