// The host outbox (spec/01 § Host outbox, spec/02 § Host outbox).
//
// Every transcript event the host sends the server is appended here first,
// under a position numbered across the whole host. The server acknowledges a
// position once it has recorded everything up to it; until then the event is
// kept on disk, so a dropped link, a half-open socket or a host restart costs
// nothing: after every reconnect the host resends what is past the last
// acknowledgement, and the server takes a resend of a position it holds once.
//
// An append is durable when `append` returns (the file and, for a new file, its
// directory are fsynced; `@patch/wire/numbered-log` does it), and a write that fails throws: an event that is not on
// disk is not an event the host may carry on as if it had logged.
//
// One file, `<patchHome>/outbox.jsonl`: `{"epoch":"…"}` first, which names this
// outbox (positions only mean something within one epoch), then one
// `{"p":<position>,"e":<event>}` line per event and `{"ack":<position>}` lines
// as acknowledgements arrive. The file is rewritten with only what is still owed
// once enough of it is acknowledged.

import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import { NumberedLog, type LogFs } from '@patch/wire/numbered-log';

/** Rewrite the file once this many acknowledged lines have built up. */
export const OUTBOX_COMPACT_AFTER = 2_000;

export interface OutboxEntry {
  position: number;
  event: WireEvent;
}

export interface OutboxOptions {
  path: string;
  logger: Pick<Logger, 'warn' | 'error'>;
  fs?: LogFs;
  compactAfter?: number;
  /** Called after an acknowledgement drops entries. */
  onAck?: () => void;
}

export class Outbox {
  private readonly log: NumberedLog<OutboxEntry>;

  constructor(private readonly opts: OutboxOptions) {
    this.log = new NumberedLog<OutboxEntry>({
      path: opts.path,
      logger: opts.logger,
      ...(opts.fs ? { fs: opts.fs } : {}),
      compactAfter: opts.compactAfter ?? OUTBOX_COMPACT_AFTER,
      toLine: (o) => ({ e: o.event }),
      fromLine: (rec) =>
        rec.e && typeof rec.e === 'object' ? { position: rec.p, event: rec.e as WireEvent } : null,
    });
  }

  /** Names this outbox file; the server counts positions per epoch. */
  epoch(): string {
    return this.log.epoch();
  }

  /** Keep `event` until the server acknowledges it; returns its position. Throws if it cannot be written. */
  append(event: WireEvent): number {
    return this.log.append((position) => ({ position, event })).position;
  }

  /** The server has recorded every position up to `through`. */
  ack(through: number): void {
    if (this.log.ack(through) > 0) this.opts.onAck?.();
  }

  /** Everything not yet acknowledged, oldest first. */
  pending(): readonly OutboxEntry[] {
    return this.log.pending();
  }

  /** How far the server has acknowledged; -1 before the first acknowledgement. */
  acknowledged(): number {
    return this.log.acknowledged();
  }
}
