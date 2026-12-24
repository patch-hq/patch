// The web's recordings, kept in IndexedDB as they are made so a closed or crashed tab loses at
// most the last second (spec/07 § Nothing said is lost). Audio is one record per block of a
// second, so a write never rewrites what is already kept.

import type { RecordingMeta, RecordingStore } from '@patch/client';
import type { DictationTarget } from '../stores/dictationSessionStore.js';

const DB_NAME = 'patch-recordings';
const META = 'meta';
const AUDIO = 'audio';

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(META);
      req.result.createObjectStore(AUDIO);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('recording storage unavailable'));
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  op: (meta: IDBObjectStore, audio: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([META, AUDIO], mode);
    const req = op(tx.objectStore(META), tx.objectStore(AUDIO));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error('recording storage failed'));
    tx.onabort = () => reject(tx.error ?? new Error('recording storage aborted'));
  });
}

const blocks = (id: string): IDBKeyRange => IDBKeyRange.bound([id, 0], [id, Infinity]);
// Blocks written so far, per recording: only the page that is recording appends.
const written = new Map<string, number>();

export const recordingStore: RecordingStore<DictationTarget> & {
  clear(): Promise<void>;
  all(): Promise<RecordingMeta<DictationTarget>[]>;
} = {
  /** Every recording in this browser, whoever's: the account is being left. */
  async clear() {
    written.clear();
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([META, AUDIO], 'readwrite');
      tx.objectStore(META).clear();
      tx.objectStore(AUDIO).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('recording storage failed'));
      tx.onabort = () => reject(tx.error ?? new Error('recording storage aborted'));
    });
  },
  /** Every recording in this browser, whoever's, oldest first. */
  async all() {
    const all = (await run('readonly', (m) => m.getAll())) as RecordingMeta<DictationTarget>[];
    return all.sort((a, b) => a.startedAt - b.startedAt);
  },
  async create(meta) {
    written.set(meta.id, 0);
    await run('readwrite', (m) => m.put(meta, meta.id));
  },
  async append(id, pcm) {
    const n = written.get(id) ?? 0;
    written.set(id, n + 1);
    await run('readwrite', (_m, a) => a.put(pcm.slice().buffer, [id, n]));
  },
  async read(id) {
    const parts = (await run('readonly', (_m, a) => a.getAll(blocks(id)))) as ArrayBuffer[];
    const all = new Int16Array(parts.reduce((n, p) => n + p.byteLength / 2, 0));
    let at = 0;
    for (const p of parts) {
      all.set(new Int16Array(p), at);
      at += p.byteLength / 2;
    }
    return all;
  },
  async patch(id, change) {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(META, 'readwrite');
      const store = tx.objectStore(META);
      const get = store.get(id);
      get.onsuccess = () => {
        const meta = get.result as RecordingMeta<DictationTarget> | undefined;
        if (meta) store.put({ ...meta, ...change }, id);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('recording storage failed'));
      tx.onabort = () => reject(tx.error ?? new Error('recording storage aborted'));
    });
  },
  async list(accountId) {
    return (await this.all()).filter((m) => m.accountId === accountId);
  },
  async remove(id) {
    written.delete(id);
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([META, AUDIO], 'readwrite');
      tx.objectStore(META).delete(id);
      tx.objectStore(AUDIO).delete(blocks(id));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('recording storage failed'));
      tx.onabort = () => reject(tx.error ?? new Error('recording storage aborted'));
    });
  },
};
