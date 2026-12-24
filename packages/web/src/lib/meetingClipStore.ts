// The meeting audio this browser holds until the host has it (spec/07 § Meetings: nothing said is lost). One record
// per clip, the WAV exactly as it is sent, kept in IndexedDB so a closed or crashed tab loses only the clip being
// made. A clip goes only when the host's receipt for it arrives, or the person discards it; it never expires.

const DB_NAME = 'patch-meeting-audio';
const CLIPS = 'clips';

export type Lane = 'mic' | 'system';

export interface HeldClip {
  accountId: string;
  chatId: string;
  /** One run of this surface's microphone: the numbers of its clips are its own. */
  capture: string;
  source: Lane;
  seq: number;
  capturedAt: number;
  speakerName?: string;
  device: string;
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
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => void req.result.createObjectStore(CLIPS);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('meeting audio storage unavailable'));
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  op: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CLIPS, mode);
    const req = op(tx.objectStore(CLIPS));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error('meeting audio storage failed'));
    tx.onabort = () => reject(tx.error ?? new Error('meeting audio storage aborted'));
  });
}

export const meetingClipStore = {
  /** Rejects when the browser will not keep it (storage full): the caller says so. */
  async put(clip: HeldClip): Promise<void> {
    await run('readwrite', (s) => s.put(clip, clipKey(clip)));
  },
  /** Every clip of every account in this browser, oldest capture first. */
  async all(): Promise<HeldClip[]> {
    const all = (await run('readonly', (s) => s.getAll())) as HeldClip[];
    return all.sort((a, b) => a.capturedAt - b.capturedAt || a.seq - b.seq);
  },
  async remove(clip: Pick<HeldClip, 'chatId' | 'capture' | 'source' | 'seq'>): Promise<void> {
    await run('readwrite', (s) => s.delete(clipKey(clip)));
  },
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.clear());
  },
};
