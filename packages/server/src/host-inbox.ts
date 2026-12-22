// The server's inbox for each host (spec/01 § Host inbox): the matching half of
// the host outbox. A person's message for a host is written here, numbered per
// host and fsynced, before the surface is told it was accepted. It is sent with
// its position, resent until the host acknowledges the position, and applied by
// the host once. A host that is online, away or not yet known takes the same
// path; only the time to the acknowledgement differs.
//
// One file per host, `<dataDir>/host-inbox/<host>.jsonl`, append-only:
//   {"epoch":"…"}                     first line, names this inbox
//   {"p":n,"s":surface,"e":event,"at":ms}   an entry (a later line for the same p replaces it)
//   {"ack":n}                         the host applied everything up to n
// Rewritten with only what is owed once enough is acknowledged.
//
// Transport only: what waits for an away host, and when it expires, is the
// server queue's (`server-queue.ts`).

import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { isInboxEvent, personFieldOf, type PersonField, type WireEvent } from '@patch/wire';
import { NumberedLog } from '@patch/wire/numbered-log';

export interface InboxEntry {
  position: number;
  surfaceId: string;
  event: WireEvent;
  at: number;
}

export interface HostInboxOptions {
  /** Where the inbox files live. Absent keeps the inbox in memory only (tests). */
  dataDir?: string;
  logger: Pick<Logger, 'warn' | 'error'>;
  now?: () => number;
  /** Rewrite the file once this many dead lines have built up. */
  compactAfter?: number;
}

export const INBOX_COMPACT_AFTER = 2_000;

const NONE: ReadonlySet<PersonField> = new Set();

export class HostInbox {
  private readonly dir: string | null;
  private readonly now: () => number;
  private readonly hosts = new Map<string, NumberedLog<InboxEntry>>();
  /** Per host and chat, the position of the latest person's change to each field the host has not been seen to apply. */
  private readonly changes = new Map<string, Map<string, Map<PersonField, number>>>();
  private readonly personChangeListeners = new Set<(hostId: string, event: WireEvent) => void>();

  constructor(private readonly opts: HostInboxOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.dir = opts.dataDir ? join(opts.dataDir, 'host-inbox') : null;
    if (this.dir !== null) {
      mkdirSync(this.dir, { recursive: true });
      for (const name of readdirSync(this.dir)) {
        if (!name.endsWith('.jsonl')) continue;
        this.log(decodeURIComponent(name.slice(0, -'.jsonl'.length)));
      }
    }
  }

  /** Names this host's inbox; a host that remembers another epoch starts again. */
  epochOf(hostId: string): string {
    return this.log(hostId).epoch();
  }

  /**
   * Keep `event` for `hostId` and return its entry. Durable when it returns; a
   * write that fails throws, so the surface is never told it was accepted.
   */
  append(hostId: string, surfaceId: string, event: WireEvent): InboxEntry {
    if (!isInboxEvent(event)) {
      throw new Error(`host inbox: ${event.type} is not an inbox event`);
    }
    const entry = this.log(hostId).append((position) => ({
      position,
      surfaceId,
      event,
      at: this.now(),
    }));
    this.noteChange(hostId, entry);
    if (personFieldOf(event)) this.personChangeListeners.forEach((l) => l(hostId, event));
    return entry;
  }

  /** Hear each person's change to a chat's archive, pin, snooze or hide once it is kept for its host. */
  onPersonChange(listener: (hostId: string, event: WireEvent) => void): void {
    this.personChangeListeners.add(listener);
  }

  /**
   * The fields of `chatId` still held back from a host frame stamped `applied` (its inbox epoch and highest
   * applied position): a person's change to them sits at a later position. Fields the stamp covers are
   * released, so what is kept follows the changes still outstanding, not the chats there are.
   */
  heldFields(
    hostId: string,
    chatId: string,
    applied: { epoch: string; through: number } | undefined,
  ): ReadonlySet<PersonField> {
    const fields = this.changes.get(hostId)?.get(chatId);
    if (!fields) return NONE;
    const through = applied?.epoch === this.log(hostId).epoch() ? applied.through : -1;
    const held = new Set<PersonField>();
    for (const [field, position] of fields) {
      if (position > through) held.add(field);
      else fields.delete(field);
    }
    if (fields.size === 0) this.changes.get(hostId)!.delete(chatId);
    return held;
  }

  /** Everything the host has not acknowledged, oldest first. */
  pending(hostId: string): readonly InboxEntry[] {
    return this.hosts.get(hostId)?.pending() ?? [];
  }

  /**
   * A chat's owed entries leave `from` for `to`: each is appended to `to` and its place in `from`'s inbox is
   * taken by `placeholder`, so numbering stays contiguous and an away host that returns applies none of them.
   * A `chat.moved` is never carried over. Returns the entries now owed to `to`.
   */
  moveChat(from: string, to: string, chatId: string, placeholder: WireEvent): InboxEntry[] {
    const owed = this.pending(from).filter(
      (e) => e.event.type !== 'chat.moved' && (e.event as { chatId?: unknown }).chatId === chatId,
    );
    this.changes.get(from)?.delete(chatId);
    return owed.map((e) => {
      const carried = this.log(to).append((position) => ({ ...e, position }));
      this.noteChange(to, carried);
      this.log(from).replace({ ...e, event: placeholder });
      return carried;
    });
  }

  /** An owed entry the host must never be handed: `placeholder` takes its position, so numbering stays contiguous. */
  withhold(hostId: string, entry: InboxEntry, placeholder: WireEvent): InboxEntry {
    const held = { ...entry, event: placeholder };
    this.log(hostId).replace(held);
    return held;
  }

  /** The host applied every position up to `through` of inbox `epoch`. */
  ack(hostId: string, epoch: string, through: number): void {
    const log = this.hosts.get(hostId);
    if (!log) return;
    if (epoch !== log.epoch()) {
      // An acknowledgement of an inbox that has since been replaced says nothing
      // about this one.
      this.opts.logger.warn(
        { hostId, epoch, current: log.epoch() },
        'host inbox: acknowledgement for a different inbox; ignored',
      );
      return;
    }
    log.ack(through);
  }

  /** A host was removed from the account: its inbox can never be delivered. */
  forget(hostId: string): void {
    this.changes.delete(hostId);
    if (!this.hosts.delete(hostId)) return;
    if (this.dir !== null) rmSync(this.pathOf(hostId), { force: true });
  }

  private log(hostId: string): NumberedLog<InboxEntry> {
    let log = this.hosts.get(hostId);
    if (!log) {
      log = new NumberedLog<InboxEntry>({
        path: this.dir === null ? null : this.pathOf(hostId),
        logger: this.opts.logger,
        compactAfter: this.opts.compactAfter ?? INBOX_COMPACT_AFTER,
        // A lost acknowledgement only means the host is sent the entry again.
        syncAck: false,
        toLine: (e) => ({ s: e.surfaceId, e: e.event, at: e.at }),
        fromLine: (rec) =>
          typeof rec.s === 'string' &&
          typeof rec.at === 'number' &&
          rec.e &&
          typeof rec.e === 'object'
            ? { position: rec.p, surfaceId: rec.s, event: rec.e as WireEvent, at: rec.at }
            : null,
      });
      this.hosts.set(hostId, log);
      for (const entry of log.pending()) this.noteChange(hostId, entry);
    }
    return log;
  }

  private noteChange(hostId: string, { position, event }: InboxEntry): void {
    const field = personFieldOf(event);
    const chatId = (event as { chatId?: string }).chatId;
    if (!field || chatId === undefined) return;
    const chats = this.changes.get(hostId) ?? new Map<string, Map<PersonField, number>>();
    const fields = chats.get(chatId) ?? new Map<PersonField, number>();
    fields.set(field, position);
    chats.set(chatId, fields);
    this.changes.set(hostId, chats);
  }

  private pathOf(hostId: string): string {
    return join(this.dir!, `${encodeURIComponent(hostId)}.jsonl`);
  }
}
