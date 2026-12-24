// The bytes of files a queued turn has yet to upload, kept in IndexedDB so the
// turn survives the page closing (localStorage cannot hold files).

const DB_NAME = 'patch-outbox';
const STORE = 'files';

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('outbox storage unavailable'));
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  op: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = op(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error('outbox storage failed'));
    tx.onabort = () => reject(tx.error ?? new Error('outbox storage aborted'));
  });
}

interface Stored {
  bytes: ArrayBuffer;
  name: string;
  type: string;
  lastModified: number;
}

export async function putBlob(key: string, file: File): Promise<void> {
  const stored: Stored = {
    bytes: await file.arrayBuffer(),
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
  };
  await run('readwrite', (s) => s.put(stored, key));
}

export async function getBlob(key: string): Promise<File | undefined> {
  const stored = await run('readonly', (s) => s.get(key) as IDBRequest<Stored | undefined>);
  return (
    stored &&
    new File([stored.bytes], stored.name, { type: stored.type, lastModified: stored.lastModified })
  );
}

export const clearBlobs = (): Promise<undefined> => run('readwrite', (s) => s.clear());

export const deleteBlob = (key: string): Promise<undefined> =>
  run('readwrite', (s) => s.delete(key));
