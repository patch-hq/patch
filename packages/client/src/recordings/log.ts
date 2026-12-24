// A recording is kept on the device as it is made, so it survives the app being killed or updated
// (spec/07 § Nothing said is lost). It is indexed by account, written in blocks of a second as frames
// arrive (no timer), and removed only when its words have landed or the person throws it away.

/** One second of 16 kHz audio: the most a kill can lose. */
export const BLOCK_SAMPLES = 16_000;

export interface RecordingMeta<T = unknown> {
  id: string;
  accountId: string;
  startedAt: number;
  /** Where the words go: the surface's own description of the input the person was dictating into. */
  target: T;
  /** Send was pressed: the words go out as soon as they have all landed. */
  sendAfter: boolean;
  /** The words have been put where they go; a launch that finds this only removes the audio, so they never land twice. */
  landed: boolean;
}

/** The device's storage for recordings; a surface supplies one (files on the phone, IndexedDB on the web). */
export interface RecordingStore<T = unknown> {
  create(meta: RecordingMeta<T>): Promise<void>;
  append(id: string, pcm: Int16Array): Promise<void>;
  read(id: string): Promise<Int16Array>;
  patch(
    id: string,
    change: Partial<Pick<RecordingMeta<T>, 'target' | 'sendAfter' | 'landed'>>,
  ): Promise<void>;
  list(accountId: string): Promise<RecordingMeta<T>[]>;
  remove(id: string): Promise<void>;
}

export interface RecordingLog<T = unknown> {
  /** Keep a frame. Returns at once; a block is written when a second of audio has gathered. */
  write(pcm: Int16Array): void;
  /** Change the recording's facts, in order with its writes (a change made before it exists is not lost). */
  patch(change: Parameters<RecordingStore<T>['patch']>[1]): void;
  /** Write what is left and wait for every write. */
  end(): Promise<void>;
}

/** Starts at once; frames are kept while it is made. `onFail` hears the first failure to create or write, and nothing is written after it. */
export function startRecordingLog<T>(
  store: RecordingStore<T>,
  meta: RecordingMeta<T>,
  onFail: (error: Error) => void,
): RecordingLog<T> {
  let pending: Int16Array[] = [];
  let gathered = 0;
  let failed = false;
  let tail: Promise<void> = Promise.resolve();

  const attempt = (work: () => Promise<void>): void => {
    tail = tail.then(async () => {
      if (failed) return;
      try {
        await work();
      } catch (e) {
        failed = true;
        onFail(e as Error);
      }
    });
  };
  attempt(() => store.create(meta));

  const flush = (): void => {
    const pcm = new Int16Array(gathered);
    let at = 0;
    for (const p of pending) {
      pcm.set(p, at);
      at += p.length;
    }
    pending = [];
    gathered = 0;
    attempt(() => store.append(meta.id, pcm));
  };

  return {
    write(pcm) {
      pending.push(pcm);
      gathered += pcm.length;
      if (gathered >= BLOCK_SAMPLES) flush();
    },
    patch: (change) => attempt(() => store.patch(meta.id, change)),
    async end() {
      if (gathered > 0) flush();
      await tail;
    },
  };
}
