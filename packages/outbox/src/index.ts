// The outbox (spec/12 § Guaranteed input delivery). A turn is stored before
// anything else happens to it, uploaded, sent in order per chat, and removed
// when the host acknowledges it by its localId. What is stored is all there is:
// `resume()` after a restart rebuilds every lane from storage.

import type { AttachmentRef, ChatInputEvent } from '@patch/wire';

export const SEND_ATTEMPTS = 3;
export const UPLOAD_TIMEOUT_MS = 120_000;

export interface OutboxFile {
  /** Names the file within its turn; also the id it has on a draft it was attached to. */
  key: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'file';
  /** Where this surface holds the bytes (a file uri on mobile, a blob key on web). */
  source?: string;
  /** A served url, for a file another surface attached and this one never had. */
  url?: string;
  width?: number;
  height?: number;
  /** Set once the file is on the server. */
  ref?: AttachmentRef;
}

export interface OutboxTurn {
  chatId: string;
  text: string;
  files: OutboxFile[];
  /** The Tools panel's OFF set as it was when the user pressed Send. */
  disabledTools: string[];
  /** Folds the turn into the bubble with this original seq. */
  retryOfSeq?: number;
  /** Host holds the turn until the running one ends. */
  afterTurn?: boolean;
  /** Once sent, ask the host to run this turn now instead of after the running one. */
  interrupt?: boolean;
  /** The new-chat draft the files were attached to; they move to the chat first. */
  draftId?: string;
  /** Not sent until `release`: a pre-send check is running. */
  held?: boolean;
  /** The chat's folder, for a surface that has no row for the chat yet. */
  folder?: string;
}

export interface OutboxEntry extends OutboxTurn {
  localId: string;
  /** Orders the chat's lane. */
  at: number;
  promoted: boolean;
  attempts: number;
  /** Terminal until the user retries or discards. */
  failure?: { stage: 'upload' | 'send' | 'blocked'; message: string };
}

export type OutboxChange =
  | { type: 'upsert'; entry: OutboxEntry }
  /** The entry just failed; the user has to act. */
  | { type: 'failed'; entry: OutboxEntry }
  | { type: 'remove'; chatId: string; localId: string; delivered: boolean };

export type OutboxPhase = 'uploading' | 'held' | 'sending' | 'failed';

export function phaseOf(entry: OutboxEntry): OutboxPhase {
  if (entry.failure) return 'failed';
  if (!entry.promoted || entry.files.some((f) => !f.ref)) return 'uploading';
  return entry.held ? 'held' : 'sending';
}

export interface OutboxStorage {
  set(key: string, value: string): void | Promise<void>;
  delete(key: string): void | Promise<void>;
  /** Every stored [key, value] whose key starts with `prefix`. */
  entries(prefix: string): [string, string][] | Promise<[string, string][]>;
}

export interface OutboxPorts {
  storage: OutboxStorage;
  /** A stored value could not be read on `resume()`. It stays in storage, untouched; tell the user. */
  corrupt(key: string, error: Error): void;
  /** Move the files of `entry.draftId` onto the chat; the refs of those already uploaded, by key. */
  promote(entry: OutboxEntry): Promise<Record<string, AttachmentRef>>;
  upload(entry: OutboxEntry, file: OutboxFile): Promise<AttachmentRef>;
  /** Throws while there is no link; the entry is sent again by `reconnected`. */
  send(event: ChatInputEvent, entry: OutboxEntry): void;
  /** The entry has left the outbox: drop what the surface kept for it (blobs). */
  release?(entry: OutboxEntry): void | Promise<void>;
  uploadTimeoutMs?: number;
  sendAttempts?: number;
}

export function chatInputEvent(entry: OutboxEntry): ChatInputEvent {
  const attachments = entry.files.flatMap((f) => (f.ref ? [f.ref] : []));
  return {
    type: 'chat.input',
    chatId: entry.chatId,
    message: entry.text,
    localId: entry.localId,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(entry.disabledTools.length > 0 ? { disabledTools: entry.disabledTools } : {}),
    ...(entry.retryOfSeq !== undefined ? { retryOfSeq: entry.retryOfSeq } : {}),
    ...(entry.afterTurn ? { afterTurn: true } : {}),
  };
}

const PREFIX = 'outbox/';
const storageKey = (chatId: string, localId: string): string => `${PREFIX}${chatId}/${localId}`;
const mapKey = (chatId: string, localId: string): string => `${chatId}\0${localId}`;

let counter = 0;

export class Outbox {
  /** Each chat's entries by localId, so a chat's lane is read without scanning the rest. */
  private readonly lanes = new Map<string, Map<string, OutboxEntry>>();
  /** The one entry per chat that has been sent and awaits its ack. */
  private readonly inFlight = new Map<string, string>();
  private readonly preparing = new Set<string>();
  private readonly listeners = new Set<(change: OutboxChange) => void>();
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly ports: OutboxPorts) {}

  subscribe(listener: (change: OutboxChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(chatId: string, localId: string): OutboxEntry | undefined {
    return this.lanes.get(chatId)?.get(localId);
  }

  list(): OutboxEntry[] {
    return [...this.lanes.values()].flatMap((lane) => [...lane.values()]);
  }

  private add(entry: OutboxEntry): void {
    let lane = this.lanes.get(entry.chatId);
    if (!lane) this.lanes.set(entry.chatId, (lane = new Map()));
    lane.set(entry.localId, entry);
  }

  private drop(entry: OutboxEntry): void {
    const lane = this.lanes.get(entry.chatId);
    lane?.delete(entry.localId);
    if (lane?.size === 0) this.lanes.delete(entry.chatId);
  }

  /** The turn is stored before this resolves; a storage failure rejects and leaves nothing behind. */
  async enqueue(turn: OutboxTurn): Promise<string> {
    counter += 1;
    const localId = `m-${Date.now().toString(36)}-${counter}-${Math.random().toString(36).slice(2, 6)}`;
    const entry: OutboxEntry = {
      ...turn,
      localId,
      at: Date.now() * 1000 + (counter % 1000),
      promoted: turn.draftId === undefined || turn.files.length === 0,
      attempts: 0,
    };
    this.add(entry);
    this.emit({ type: 'upsert', entry });
    try {
      await this.persist(entry);
    } catch (err) {
      this.drop(entry);
      this.emit({ type: 'remove', chatId: entry.chatId, localId, delivered: false });
      throw err;
    }
    this.start(entry);
    return localId;
  }

  /** Reload every stored entry and restart its lane. The only restart path. A failed turn gets another go; a blocked one waits for the user. An unreadable value is reported and left in storage; the rest resume. */
  async resume(): Promise<void> {
    const stored: OutboxEntry[] = [];
    for (const [key, value] of await this.ports.storage.entries(PREFIX)) {
      try {
        stored.push(JSON.parse(value) as OutboxEntry);
      } catch (err) {
        console.error(`outbox: stored turn ${key} is unreadable and was not resumed`, err);
        this.ports.corrupt(key, err as Error);
      }
    }
    stored.sort((a, b) => a.at - b.at);
    for (const entry of stored) {
      entry.attempts = 0;
      if (entry.failure?.stage !== 'blocked') delete entry.failure;
      this.add(entry);
      this.emit({ type: 'upsert', entry });
    }
    for (const entry of stored) if (!entry.failure) this.start(entry);
  }

  /** The host took it (`chat.input_ack`, `chat.queued`). A repeat is a no-op. */
  ack(chatId: string, localId: string): void {
    const entry = this.get(chatId, localId);
    if (entry) this.settle(entry, true);
  }

  /** The chat refused the turn in flight (`chat.error`, which names no localId). */
  refused(chatId: string): void {
    const head = this.inFlight.get(chatId);
    const entry = head === undefined ? undefined : this.get(chatId, head);
    if (entry) this.settle(entry, true);
  }

  /** The link is back: send each lane's head again, or only the lanes `only` accepts. The host dedups on localId. */
  reconnected(only?: (chatId: string) => boolean): void {
    for (const [chatId, localId] of [...this.inFlight]) {
      if (only && !only(chatId)) continue;
      const entry = this.get(chatId, localId)!;
      if (entry.attempts >= (this.ports.sendAttempts ?? SEND_ATTEMPTS)) {
        this.fail(entry, 'send', 'not acknowledged');
        continue;
      }
      this.transmit(entry);
    }
  }

  release(chatId: string, localId: string): void {
    const entry = this.get(chatId, localId);
    if (!entry?.held) return;
    entry.held = false;
    this.changed(entry);
    this.pump(chatId);
  }

  /** A pre-send check refused the turn. It stays with its files until the user retries it anyway or discards it. */
  block(chatId: string, localId: string, message: string): void {
    const entry = this.get(chatId, localId);
    if (entry) this.fail(entry, 'blocked', message);
  }

  /** Retry a failed turn: it rejoins its chat's lane at the back. Retrying a blocked turn sends it anyway. */
  retry(chatId: string, localId: string): void {
    const entry = this.get(chatId, localId);
    if (!entry?.failure) return;
    if (entry.failure.stage === 'blocked') delete entry.held;
    delete entry.failure;
    entry.attempts = 0;
    entry.at = Date.now() * 1000 + (++counter % 1000);
    this.changed(entry);
    this.start(entry);
  }

  /** Drop a turn that was never delivered (discard, or a refused hook check). */
  discard(chatId: string, localId: string): void {
    const entry = this.get(chatId, localId);
    if (entry) this.settle(entry, false);
  }

  private start(entry: OutboxEntry): void {
    void this.prepare(entry);
  }

  /** Move draft files onto the chat and upload the rest, in parallel. */
  private async prepare(entry: OutboxEntry): Promise<void> {
    const key = mapKey(entry.chatId, entry.localId);
    if (this.preparing.has(key)) return;
    this.preparing.add(key);
    try {
      if (!entry.promoted) {
        const refs = await this.ports.promote(entry);
        for (const f of entry.files) f.ref ??= refs[f.key];
        entry.promoted = true;
        await this.persist(entry);
        this.emit({ type: 'upsert', entry });
      }
      const timeoutMs = this.ports.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS;
      const results = await Promise.allSettled(
        entry.files
          .filter((f) => !f.ref)
          .map(async (f) => {
            f.ref = await withTimeout(this.ports.upload(entry, f), timeoutMs, f.name);
            await this.persist(entry);
            this.emit({ type: 'upsert', entry });
          }),
      );
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason;
    } catch (err) {
      this.preparing.delete(key);
      this.fail(entry, 'upload', (err as Error).message);
      return;
    }
    this.preparing.delete(key);
    this.pump(entry.chatId);
  }

  /** Send the first ready turn of the chat, once nothing is awaiting an ack. */
  private pump(chatId: string): void {
    if (this.inFlight.has(chatId)) return;
    let head: OutboxEntry | undefined;
    for (const e of this.lanes.get(chatId)?.values() ?? []) {
      if (!e.failure && (!head || e.at < head.at)) head = e;
    }
    if (!head || phaseOf(head) !== 'sending') return;
    this.inFlight.set(chatId, head.localId);
    this.transmit(head);
  }

  private transmit(entry: OutboxEntry): void {
    try {
      this.ports.send(chatInputEvent(entry), entry);
    } catch {
      return;
    }
    entry.attempts += 1;
  }

  private fail(
    entry: OutboxEntry,
    stage: NonNullable<OutboxEntry['failure']>['stage'],
    message: string,
  ): void {
    entry.failure = { stage, message };
    if (this.inFlight.get(entry.chatId) === entry.localId) this.inFlight.delete(entry.chatId);
    this.emit({ type: 'failed', entry });
    void this.persist(entry);
    this.pump(entry.chatId);
  }

  private settle(entry: OutboxEntry, delivered: boolean): void {
    this.drop(entry);
    if (this.inFlight.get(entry.chatId) === entry.localId) this.inFlight.delete(entry.chatId);
    this.emit({ type: 'remove', chatId: entry.chatId, localId: entry.localId, delivered });
    this.writes = this.writes
      .then(() => this.ports.storage.delete(storageKey(entry.chatId, entry.localId)))
      .then(() => this.ports.release?.(entry));
    this.pump(entry.chatId);
  }

  private changed(entry: OutboxEntry): void {
    this.emit({ type: 'upsert', entry });
    void this.persist(entry);
  }

  private persist(entry: OutboxEntry): Promise<void> {
    const write = this.writes.then(() =>
      this.get(entry.chatId, entry.localId) === entry
        ? this.ports.storage.set(storageKey(entry.chatId, entry.localId), JSON.stringify(entry))
        : undefined,
    );
    this.writes = write.catch(() => undefined);
    return write;
  }

  private emit(change: OutboxChange): void {
    for (const l of this.listeners) l(change);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`upload of ${what} timed out`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

const creating = new Map<string, Promise<string>>();

/**
 * The chat a new-chat draft becomes, created at most once: Send and Call both
 * ask for it and get the same id, whether it was made a moment ago, by the
 * other button, or before a restart (`committed`). The draft's id is the
 * spawn's `localId`, so the server answers a repeat with the same chat.
 */
export function ensureDraftChat(
  draftId: string,
  draft: {
    committed: string | undefined;
    create(localId: string): Promise<string>;
    commit(chatId: string): void;
  },
): Promise<string> {
  if (draft.committed !== undefined) return Promise.resolve(draft.committed);
  let pending = creating.get(draftId);
  if (!pending) {
    pending = draft
      .create(draftId)
      .then((chatId) => {
        draft.commit(chatId);
        return chatId;
      })
      .finally(() => creating.delete(draftId));
    creating.set(draftId, pending);
  }
  return pending;
}
