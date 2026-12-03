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
// A message nobody picked up for `HELD_INPUT_MAX_AGE_MS` is not delivered, and
// never dropped in silence (spec/12 § Host-offline UX): it is replaced, at the
// same position, by a `chat.held_input_expired` notice, so the chat's own writer
// records the failure when the host returns, and `onExpired` lets the server tell
// surfaces now.

import { open } from 'node:fs/promises';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Logger } from 'pino';
import {
  HELD_INPUT_MAX_AGE_MS,
  isInboxEvent,
  type ChatHeldInputExpiredEvent,
  type WireEvent,
} from '@patch/wire';

export { HELD_INPUT_MAX_AGE_MS };

export interface InboxEntry {
  position: number;
  surfaceId: string;
  event: WireEvent;
  at: number;
}

/** One message that reached its expiry, and the notice now at its position. */
export interface ExpiredInboxEntry {
  hostId: string;
  expired: InboxEntry;
  notice: InboxEntry & { event: ChatHeldInputExpiredEvent };
}

export interface HostInboxOptions {
  /** Where the inbox files live. Absent keeps the inbox in memory only (tests). */
  dataDir?: string;
  logger: Pick<Logger, 'warn' | 'error'>;
  now?: () => number;
  /** A host's name, for the notice that replaces an expired message. */
  hostName?: (hostId: string) => string | undefined;
  /** Rewrite the file once this many dead lines have built up. */
  compactAfter?: number;
}

export const INBOX_COMPACT_AFTER = 2_000;

/** setTimeout's signed-32-bit ceiling (~24.8 days). */
const MAX_TIMEOUT_MS = 2_147_483_000;

interface HostState {
  epoch: string;
  next: number;
  acked: number;
  entries: InboxEntry[];
  deadLines: number;
}

export class HostInbox {
  private readonly dir: string | null;
  private readonly now: () => number;
  private readonly hostName: (hostId: string) => string | undefined;
  private readonly compactAfter: number;
  private readonly hosts = new Map<string, HostState>();
  private onExpired: ((expired: ExpiredInboxEntry[]) => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: HostInboxOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.hostName = opts.hostName ?? (() => undefined);
    this.compactAfter = opts.compactAfter ?? INBOX_COMPACT_AFTER;
    this.dir = opts.dataDir ? join(opts.dataDir, 'host-inbox') : null;
    if (this.dir !== null) {
      mkdirSync(this.dir, { recursive: true });
      for (const name of readdirSync(this.dir)) {
        if (!name.endsWith('.jsonl')) continue;
        const hostId = decodeURIComponent(name.slice(0, -'.jsonl'.length));
        this.hosts.set(hostId, this.load(hostId));
      }
    }
  }

  /**
   * Who is told when a message expires. Armed here, and checked by `expireDue`
   * once everything it tells is ready (the server at boot).
   */
  setOnExpired(handler: (expired: ExpiredInboxEntry[]) => void): void {
    this.onExpired = handler;
    this.arm();
  }

  /** Names this host's inbox; a host that remembers another epoch starts again. */
  epochOf(hostId: string): string {
    return this.state(hostId).epoch;
  }

  /**
   * Keep `event` for `hostId` and return its entry. Durable when it returns; a
   * write that fails throws, so the surface is never told it was accepted.
   */
  append(hostId: string, surfaceId: string, event: WireEvent): InboxEntry {
    if (!isInboxEvent(event)) {
      throw new Error(`host inbox: ${event.type} is not an inbox event`);
    }
    const state = this.state(hostId);
    const entry: InboxEntry = { position: state.next, surfaceId, event, at: this.now() };
    this.write(hostId, `${JSON.stringify(lineOf(entry))}\n`, true);
    state.next += 1;
    state.entries.push(entry);
    this.arm();
    return entry;
  }

  /** Everything the host has not acknowledged, oldest first. */
  pending(hostId: string): readonly InboxEntry[] {
    return this.hosts.get(hostId)?.entries ?? [];
  }

  /** The host applied every position up to `through` of inbox `epoch`. */
  ack(hostId: string, epoch: string, through: number): void {
    const state = this.hosts.get(hostId);
    if (!state) return;
    if (epoch !== state.epoch) {
      // An acknowledgement of an inbox that has since been replaced says nothing
      // about this one.
      this.opts.logger.warn(
        { hostId, epoch, current: state.epoch },
        'host inbox: acknowledgement for a different inbox; ignored',
      );
      return;
    }
    if (through <= state.acked) return;
    state.acked = Math.min(through, state.next - 1);
    let dropped = 0;
    while (state.entries.length > 0 && state.entries[0]!.position <= state.acked) {
      state.entries.shift();
      dropped += 1;
    }
    state.deadLines += dropped + 1;
    if (state.deadLines >= this.compactAfter) this.compact(hostId, state);
    else this.write(hostId, `${JSON.stringify({ ack: state.acked })}\n`, false);
    this.arm();
  }

  /**
   * Replacing a host (spec/11 § Replacing a host): what is owed to `from` goes
   * to `to`, in order, and nothing else does. Returns how many went.
   */
  handOver(fromHostId: string, toHostId: string): number {
    this.expireDue();
    const from = this.hosts.get(fromHostId);
    if (!from) return 0;
    const moving = [...from.entries];
    for (const entry of moving) this.append(toHostId, entry.surfaceId, entry.event);
    this.forget(fromHostId);
    return moving.length;
  }

  /** A host was removed from the account: its inbox can never be delivered. */
  forget(hostId: string): void {
    if (!this.hosts.delete(hostId)) return;
    if (this.dir !== null) rmSync(this.pathOf(hostId), { force: true });
    this.arm();
  }

  /** Expire anything past its holding time now. */
  expireDue(): void {
    const cutoff = this.now() - HELD_INPUT_MAX_AGE_MS;
    const expired: ExpiredInboxEntry[] = [];
    for (const [hostId, state] of this.hosts) {
      state.entries = state.entries.map((entry) => {
        if (entry.event.type !== 'chat.input' || entry.at >= cutoff) return entry;
        const notice: InboxEntry & { event: ChatHeldInputExpiredEvent } = {
          position: entry.position,
          surfaceId: entry.surfaceId,
          at: this.now(),
          event: {
            type: 'chat.held_input_expired',
            chatId: entry.event.chatId,
            text: entry.event.message,
            heldAt: entry.at,
            hostName: this.hostName(hostId) ?? hostId,
          },
        };
        this.write(hostId, `${JSON.stringify(lineOf(notice))}\n`, true);
        expired.push({ hostId, expired: entry, notice });
        return notice;
      });
    }
    if (expired.length > 0) {
      this.opts.logger.warn(
        { count: expired.length, chats: expired.map((e) => e.notice.event.chatId) },
        'host inbox: messages for an away host expired undelivered; the chats are told',
      );
      this.onExpired?.(expired);
    }
    this.arm();
  }

  /** Stop the expiry timer (server shutdown, tests). */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private state(hostId: string): HostState {
    let state = this.hosts.get(hostId);
    if (!state) {
      state = { epoch: randomUUID(), next: 0, acked: -1, entries: [], deadLines: 0 };
      this.hosts.set(hostId, state);
      this.write(hostId, `${JSON.stringify({ epoch: state.epoch })}\n`, true);
    }
    return state;
  }

  /** Arm one timer for the soonest message still to expire. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.onExpired) return;
    let soonest: number | undefined;
    for (const state of this.hosts.values()) {
      for (const entry of state.entries) {
        if (entry.event.type !== 'chat.input') continue;
        const at = entry.at + HELD_INPUT_MAX_AGE_MS;
        if (soonest === undefined || at < soonest) soonest = at;
      }
    }
    if (soonest === undefined) return;
    const delay = Math.min(Math.max(0, soonest - this.now()) + 1, MAX_TIMEOUT_MS);
    this.timer = setTimeout(() => this.expireDue(), delay);
    this.timer.unref?.();
  }

  private pathOf(hostId: string): string {
    return join(this.dir!, `${encodeURIComponent(hostId)}.jsonl`);
  }

  /**
   * Append one line. A failure throws: an entry that is not on disk is not
   * accepted, and an acknowledgement that is not on disk only means the host is
   * sent the entry again.
   */
  private write(hostId: string, line: string, durable: boolean): void {
    if (this.dir === null) return;
    const path = this.pathOf(hostId);
    const fresh = !existsSync(path);
    const fd = openSync(path, 'a');
    try {
      writeSync(fd, line);
      if (durable) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (fresh) fsyncDir(this.dir);
  }

  private compact(hostId: string, state: HostState): void {
    if (this.dir === null) return;
    const body =
      JSON.stringify({ epoch: state.epoch }) +
      '\n' +
      JSON.stringify({ ack: state.acked }) +
      '\n' +
      state.entries.map((e) => JSON.stringify(lineOf(e)) + '\n').join('');
    const path = this.pathOf(hostId);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, body);
    const fd = openSync(tmp, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    fsyncDir(this.dir);
    state.deadLines = 2;
  }

  private load(hostId: string): HostState {
    const state: HostState = { epoch: '', next: 0, acked: -1, entries: [], deadLines: 0 };
    const byPosition = new Map<number, InboxEntry>();
    const path = this.pathOf(hostId);
    let lines = 0;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line === '') continue;
      lines += 1;
      let rec: {
        epoch?: unknown;
        ack?: unknown;
        p?: unknown;
        s?: unknown;
        e?: unknown;
        at?: unknown;
      };
      try {
        rec = JSON.parse(line) as typeof rec;
      } catch {
        // A torn last line from a crash: the append that tore it never returned,
        // so the surface was never told that message was accepted.
        this.opts.logger.warn({ hostId, path }, 'host inbox: skipped an unreadable line');
        continue;
      }
      if (typeof rec.epoch === 'string') state.epoch = rec.epoch;
      else if (typeof rec.ack === 'number') {
        if (rec.ack > state.acked) state.acked = rec.ack;
      } else if (
        typeof rec.p === 'number' &&
        typeof rec.s === 'string' &&
        typeof rec.at === 'number' &&
        rec.e &&
        typeof rec.e === 'object'
      ) {
        byPosition.set(rec.p, {
          position: rec.p,
          surfaceId: rec.s,
          event: rec.e as WireEvent,
          at: rec.at,
        });
        if (rec.p >= state.next) state.next = rec.p + 1;
      }
    }
    if (state.epoch === '') {
      throw new Error(`host inbox: ${path} has no epoch line; it is damaged`);
    }
    if (state.acked >= state.next) state.next = state.acked + 1;
    state.entries = [...byPosition.values()]
      .filter((e) => e.position > state.acked)
      .sort((a, b) => a.position - b.position);
    state.deadLines = lines - state.entries.length;
    return state;
  }
}

function lineOf(entry: InboxEntry): { p: number; s: string; e: WireEvent; at: number } {
  return { p: entry.position, s: entry.surfaceId, e: entry.event, at: entry.at };
}

/** Make a directory's entries (a file just created or renamed in it) durable. */
/** The same, off the event loop. */
export async function fsyncDirAsync(dir: string): Promise<void> {
  const fh = await open(dir, 'r');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

export function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
