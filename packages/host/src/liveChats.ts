// The host's list of chats with live or owed work (spec/02 § Chat loading).
//
// Start-up loads these and no others, so it reads only what it needs to resume
// work instead of every chat the host has ever held. The list is a plain file
// beside the chats; every other chat is opened when a frame names it.
//
// The list may name a chat that has since gone quiet (it is trimmed on a
// timer and at shutdown) but must never miss one that has work: a chat is added
// the moment it gains work, synchronously, and only ever removed after
// the host has looked at it and found none.
//
// A chat that is only waiting on a clock (a snooze) has no work to resume, so
// it is not loaded: the list instead carries when each such chat is due, and the
// host opens it then.
//
// No fallback: a list that is missing, or written before it carried due times,
// means the host builds it once from a full scan (logged). A list that exists
// but cannot be read is an error, not a reason to scan quietly.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import { backRecord, openSnoozeRecord } from '@patch/wire';
import type { ChatMeta } from './meta.js';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';

/** What a chat's own meta says about owed work. Wakes and watches live in their own files. */
export function metaHasLiveWork(m: ChatMeta): boolean {
  if ((m.pendingTurns?.length ?? 0) > 0) return true;
  if (m.status === 'deleted') return false;
  // A turn cut off by a restart waits for its person to Continue it: until then the
  // chat is loaded after every restart, or the Continue has nothing to act on.
  if (m.interrupted === true) return true;
  // A snooze that came back stays one set until its first interaction clears
  // it (spec/04 § Snooze → Back): every member must be loaded to clear together.
  if (backRecord(m.snoozeRecords) !== null) return true;
  if (m.subagent !== undefined && m.subagent.outcome === undefined) return true;
  // A turn parked on exhausted credit re-sends when the account resets.
  if (m.lastError?.outOfCredit === true) return true;
  return false;
}

/**
 * When a chat that is only waiting on a clock is due to be opened, or undefined.
 * A timed snooze is due when it ends; one that lasts until its goal is met is
 * due when its time limit runs out (`untilDoneLimitMs`).
 */
export function metaDueAt(m: ChatMeta, untilDoneLimitMs: number): number | undefined {
  if (m.status === 'deleted') return undefined;
  if (m.snoozedUntil === undefined || m.snoozedUntil === null) return undefined;
  if (m.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return m.snoozedUntil;
  const open = openSnoozeRecord(m.snoozeRecords ?? []);
  return open ? open.startedAt + untilDoneLimitMs : undefined;
}

export class LiveChats {
  private ids = new Set<string>();
  private due = new Map<string, number>();
  /** Set once the list is known to be complete: loaded from disk, or built from a scan. */
  private established = false;
  private readonly path: string;

  constructor(
    path: string,
    private readonly logger: Logger,
  ) {
    this.path = path;
  }

  /** Read the persisted list. `undefined` when there is none yet. Throws if it is unreadable. */
  load(): string[] | undefined {
    if (!existsSync(this.path)) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !Array.isArray((parsed as { chats?: unknown }).chats) ||
      !(parsed as { chats: unknown[] }).chats.every((c) => typeof c === 'string')
    ) {
      throw new Error(`live-chats list is malformed: ${this.path}`);
    }
    const dueRaw = (parsed as { due?: unknown }).due;
    if (dueRaw === undefined) return undefined;
    if (
      typeof dueRaw !== 'object' ||
      dueRaw === null ||
      !Object.values(dueRaw).every((v) => typeof v === 'number')
    ) {
      throw new Error(`live-chats list is malformed: ${this.path}`);
    }
    const chats = (parsed as { chats: string[] }).chats;
    this.ids = new Set(chats);
    this.due = new Map(Object.entries(dueRaw as Record<string, number>));
    this.established = true;
    return [...chats];
  }

  /** Replace the whole list (after a full scan). */
  reset(ids: Iterable<string>, due: Iterable<[string, number]>): void {
    this.ids = new Set(ids);
    this.due = new Map(due);
    this.established = true;
    this.write();
  }

  /** Chats waiting on a clock, with when each is due to be opened. */
  dueChats(): Array<[string, number]> {
    return [...this.due];
  }

  /** The chat's due time changed (`undefined`: it is not waiting on a clock). */
  setDue(chatId: string, at: number | undefined): void {
    if (this.due.get(chatId) === at) return;
    if (at === undefined) this.due.delete(chatId);
    else this.due.set(chatId, at);
    this.write();
  }

  has(chatId: string): boolean {
    return this.ids.has(chatId);
  }

  list(): string[] {
    return [...this.ids];
  }

  /** The chat gained work. Written before returning, so a crash a moment later still finds it. */
  add(chatId: string): void {
    if (this.ids.has(chatId)) return;
    this.ids.add(chatId);
    this.write();
  }

  /** The chat was looked at and has no work. */
  remove(chatId: string): void {
    if (!this.ids.delete(chatId)) return;
    this.write();
  }

  private write(): void {
    // Until the list is complete, a file holding only what happened since would
    // read as the whole list at the next start.
    if (!this.established) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp.${process.pid}`;
    writeFileSync(
      tmp,
      JSON.stringify({ chats: [...this.ids].sort(), due: Object.fromEntries(this.due) }),
      { mode: 0o600 },
    );
    renameSync(tmp, this.path);
    this.logger.debug({ count: this.ids.size }, 'live-chats list written');
  }
}
