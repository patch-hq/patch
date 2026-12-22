// What is sent to a host and not yet answered, and what is waiting for a host to be reachable.
//
// An entry is either on its way (a waiter holds it until the host says what
// became of it) or buffered on disk against a host that is away. The owner of
// the entries decides what a fire means; this decides when, and whether, the
// host has heard it:
//   - a host that is down gets the entry buffered; the oldest is dropped past the cap;
//   - a host that does not answer inside the ack window gets it again, a few times,
//     before the owner is told it never landed;
//   - a host catching up on a backlog is given it a few at a time;
//   - a host whose buffered entries are late is announced once, and again when it is back.

import { mkdirSync } from 'node:fs';
import type { Logger } from 'pino';
import { spokenClock, type WireEvent } from '@patch/wire';
import type { HostLink } from '../host-link.js';
import { FireDir } from './fire-dir.js';

/** What the outbox needs to know about an entry; the owner's own fields ride along untouched. */
export interface OutEntry {
  filename: string;
  /** Entries are capped, and late hosts named, by this. */
  jobId: string;
  jobName?: string;
  fireId: string;
  createdAt: number;
  hostId: string | null;
  chatId: string;
  localId: string;
  event: WireEvent;
  lateNotified?: boolean;
  ackAttempt?: number;
  retryAfter?: number;
}

export interface Waiting<E> {
  entry: E;
  timer: NodeJS.Timeout;
  /** Whether the entry goes back to the buffer when unanswered. A script answers when its command ends, so it does not. */
  resend: boolean;
}

/** A host whose buffered fires have waited past `lateAfterMs`: one outage, however many fires pile up behind it. */
export interface HostOutageInfo {
  /** The host the fires are waiting for. */
  hostId: string | null;
  /** The jobs with a fire waiting, each named once. */
  jobNames: string[];
  /** When the oldest waiting fire was due (ms epoch). */
  dueAt: number;
  /** `dueAt` told in the account's zone, zone named ("03:00 GMT"). */
  due: string;
}

export interface HostOutboxOptions<E extends OutEntry> {
  dir: string;
  hostLink: HostLink;
  logger: Logger;
  nowMs: () => number;
  timeZone: () => string;
  /** How long the host has to answer; a script's own wait is passed per entry. */
  ackTimeoutMs: number;
  ackRetries: number;
  ackRetryDelayMs: number;
  /** How many entries one host may hold unanswered. */
  maxUnackedPerHost: number;
  /** Buffered entries kept per job. */
  capPerJob: number;
  lateAfterMs: number;
  onLate?: ((info: HostOutageInfo) => void) | undefined;
  onHostBack?: ((hostId: string | null) => void) | undefined;
  /** Something that was waiting on an answer or a delay can now go: the owner flushes and drains. */
  pump: () => void;
  /** An unanswered entry is going back to the buffer, so whatever it took (a slot) is given back. */
  resent: (entry: E) => void;
  /** The host never answered, and the entry will not be sent again. */
  gaveUp: (entry: E, error: string) => void;
}

export class HostOutbox<E extends OutEntry> {
  private readonly buffer: FireDir<E>;
  private readonly waiting = new Map<string, Waiting<E>[]>();
  /** Hosts whose outage has been announced and not yet closed; null until seeded from the buffered files. */
  private outages: Set<string | null> | null = null;
  private pumpScheduled = false;
  private closed = false;

  constructor(private readonly o: HostOutboxOptions<E>) {
    this.buffer = new FireDir<E>(o.dir, o.logger, 'buffered fire');
    mkdirSync(o.dir, { recursive: true });
  }

  close(): void {
    this.closed = true;
    for (const list of this.waiting.values()) for (const w of list) clearTimeout(w.timer);
    this.waiting.clear();
  }

  // ---- buffered entries ----------------------------------------------------

  /** Holds an entry for a host that cannot be reached; past the cap the oldest of its job goes. */
  hold(entry: E): void {
    this.buffer.put(entry.filename, entry);
    const entries = this.listForJob(entry.jobId);
    while (entries.length > this.o.capPerJob) {
      const oldest = entries.shift();
      /* v8 ignore next */
      if (!oldest) break;
      this.buffer.remove(oldest.filename);
      this.o.logger.warn(
        { jobId: entry.jobId, droppedFireId: oldest.fireId, cap: this.o.capPerJob },
        'jobs: pending buffer overflow, dropped oldest',
      );
    }
  }

  /** Every buffered entry, oldest first. */
  list(): E[] {
    return this.buffer
      .list()
      .map((r) => r.entry)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  listForJob(jobId: string): E[] {
    return this.list().filter((e) => e.jobId === jobId);
  }

  /**
   * Hands each buffered entry that can go to `release`, which says what the owner makes of it:
   * the entry to send, `'wait'` to leave it buffered, or `'taken'` when the owner has put it
   * somewhere else. Called when a host comes back and whenever an answer frees room.
   */
  flush(release: (entry: E) => E | 'wait' | 'taken', transmit: (entry: E) => void): number {
    if (this.o.hostLink.status() !== 'online') return 0;
    let flushed = 0;
    for (const entry of this.list()) {
      // Only release an entry to the host it was buffered FOR. Another host
      // coming online says nothing about this one.
      if (entry.hostId !== null && !this.o.hostLink.isOnline(entry.hostId)) continue;
      if (entry.retryAfter !== undefined && this.o.nowMs() < entry.retryAfter) continue;
      // A host catching up on a backlog gets it a few at a time: each answer
      // releases the next, so it is never asked for more than it can answer
      // inside the ack window.
      if (!this.hasRoom(entry.hostId)) continue;
      const next = release(entry);
      if (next === 'wait') continue;
      if (next !== 'taken') {
        transmit(next);
        flushed += 1;
      }
      this.buffer.remove(entry.filename);
    }
    if (flushed > 0) {
      this.o.logger.info({ flushed }, 'jobs: flushed pending actions on host online');
    }
    return flushed;
  }

  // ---- entries on their way ------------------------------------------------

  /** Parks an entry sent to a host until it says what became of it. `waitMs` overrides the ack window. */
  await(entry: E, waitMs?: number): void {
    const bound = waitMs ?? this.o.ackTimeoutMs;
    const resend = entry.event.type !== 'job.exec_request';
    const timer = setTimeout(() => this.unanswered(entry, bound, resend), bound);
    // A pending outcome must never hold the process open.
    timer.unref?.();
    const list = this.waiting.get(entry.chatId) ?? [];
    list.push({ entry, timer, resend });
    this.waiting.set(entry.chatId, list);
  }

  /** Removes and returns the oldest waiter for a chat (optionally by localId). */
  take(chatId: string, localId?: string): Waiting<E> | null {
    const list = this.waiting.get(chatId);
    if (!list || list.length === 0) return null;
    const idx = localId === undefined ? 0 : list.findIndex((w) => w.entry.localId === localId);
    if (idx < 0) return null;
    const [w] = list.splice(idx, 1);
    if (list.length === 0) this.waiting.delete(chatId);
    if (!w) return null;
    clearTimeout(w.timer);
    // An answer frees the host's next buffered entry.
    this.schedulePump();
    return w;
  }

  /** The most recently parked waiter, for the host's placeholder id. */
  takeNewest(): Waiting<E> | null {
    let newest: Waiting<E> | null = null;
    for (const list of this.waiting.values()) {
      for (const w of list) {
        if (newest === null || w.entry.createdAt >= newest.entry.createdAt) newest = w;
      }
    }
    return newest ? this.take(newest.entry.chatId, newest.entry.localId) : null;
  }

  /** Releases whatever was waiting on an answer or a retry delay, once, on the next tick. */
  schedulePump(): void {
    if (this.pumpScheduled || this.closed) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      if (!this.closed) this.o.pump();
    });
  }

  /** Whether a host has room for another entry before it has answered the ones it has. */
  hasRoom(hostId: string | null): boolean {
    if (hostId === null) return true;
    let n = 0;
    for (const list of this.waiting.values()) {
      for (const w of list) {
        if (w.entry.hostId === hostId && w.resend) n += 1;
      }
    }
    return n < this.o.maxUnackedPerHost;
  }

  /**
   * The host did not answer inside the ack window. It may have been frozen or
   * mid-reconnect rather than gone, so the entry goes back to the buffer to be
   * sent again after a short wait. Only when the resends run out is it given up.
   */
  private unanswered(entry: E, bound: number, resend: boolean): void {
    const w = this.take(entry.chatId, entry.localId);
    if (!w) return;
    // A host that dropped off mid-wait did not refuse the entry, it never heard it: held again
    // for when it is back, with its retries untouched, not given up on.
    if (resend && entry.hostId !== null && !this.o.hostLink.isOnline(entry.hostId)) {
      this.buffer.put(entry.filename, entry);
      this.o.logger.warn(
        { jobId: entry.jobId, hostId: entry.hostId, chatId: entry.chatId },
        'jobs: host went away before answering the fire, held until it is back',
      );
      this.o.resent(entry);
      return;
    }
    let resendFailed: string | undefined;
    if (resend && (entry.ackAttempt ?? 0) < this.o.ackRetries) {
      try {
        this.sendAgain(entry);
        return;
      } catch (err) {
        // Thrown from this timer it exited the server, with the entry already
        // off the waiting list and no outcome recorded. It is given up on.
        resendFailed = (err as Error).message;
        this.o.logger.error(
          { err, jobId: entry.jobId, hostId: entry.hostId },
          'jobs: could not queue the fire to be sent again',
        );
      }
    }
    this.o.gaveUp(
      entry,
      `no answer from host ${entry.hostId ?? 'unknown'} within ${bound}ms — the fire was sent but never confirmed` +
        (resendFailed !== undefined ? `, and it could not be queued again: ${resendFailed}` : ''),
    );
  }

  private sendAgain(entry: E): void {
    const attempt = (entry.ackAttempt ?? 0) + 1;
    this.buffer.put(entry.filename, {
      ...entry,
      ackAttempt: attempt,
      retryAfter: this.o.nowMs() + this.o.ackRetryDelayMs,
    });
    this.o.logger.warn(
      {
        jobId: entry.jobId,
        hostId: entry.hostId,
        chatId: entry.chatId,
        attempt,
        of: this.o.ackRetries,
      },
      'jobs: host did not answer the fire, will send it again',
    );
    this.o.resent(entry);
    // +1ms: a timer can fire a millisecond ahead of Date.now(), and the pump would then
    // skip this entry as not yet due with nothing left to wake it again.
    setTimeout(() => this.schedulePump(), this.o.ackRetryDelayMs + 1).unref?.();
  }

  // ---- late hosts ----------------------------------------------------------

  /**
   * Announces each host outage once, and its end once. A host is in outage while
   * any entry waiting on it is past `lateAfterMs`; further entries piling up
   * behind it add nothing. Announced entries are marked in the buffer so a
   * restart does not announce the outage again.
   */
  checkLate(): void {
    if (!this.o.onLate) return;
    const now = this.o.nowMs();
    const buffered = this.list();
    const outages = (this.outages ??= new Set(
      buffered.filter((e) => e.lateNotified === true).map((e) => e.hostId),
    ));
    const lateByHost = new Map<string | null, E[]>();
    for (const entry of buffered) {
      if (now - entry.createdAt <= this.o.lateAfterMs) continue;
      lateByHost.set(entry.hostId, [...(lateByHost.get(entry.hostId) ?? []), entry]);
    }
    for (const [hostId, late] of lateByHost) {
      for (const entry of late) {
        if (entry.lateNotified !== true)
          this.buffer.put(entry.filename, { ...entry, lateNotified: true });
      }
      if (outages.has(hostId)) continue;
      outages.add(hostId);
      const dueAt = Math.min(...late.map((e) => e.createdAt));
      this.o.onLate({
        hostId,
        jobNames: [...new Set(late.map((e) => e.jobName ?? e.jobId))],
        dueAt,
        due: this.dueText(dueAt),
      });
    }
    for (const hostId of [...outages]) {
      if (lateByHost.has(hostId)) continue;
      outages.delete(hostId);
      this.o.onHostBack?.(hostId);
    }
  }

  /** Whether an entry has been waiting past the late bound. */
  isLate(entry: E): boolean {
    return this.o.nowMs() - entry.createdAt > this.o.lateAfterMs;
  }

  /** When something was due, in words, in the account's zone. */
  dueText(dueAt: number): string {
    // A fire must never be lost over how its lateness is worded, so a missing
    // zone is logged as an error and the time is said to be unknown.
    try {
      return spokenClock(dueAt, this.o.nowMs(), this.o.timeZone());
    } catch (err) {
      this.o.logger.error({ err }, 'job-dispatcher: cannot tell when a late fire was due');
      return 'an unknown time (the account time zone is not set)';
    }
  }
}
