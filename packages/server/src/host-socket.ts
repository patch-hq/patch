// The live socket of one host: keepalive, the inbox resent until acknowledged, and the host's outbox taken
// frame by frame, in order, acknowledged once what it holds is durable.

import type WebSocket from 'ws';
import type { Logger } from 'pino';
import { encode, isOutboxEvent, type WireEvent } from '@patch/wire';
import { HOST_PING_INTERVAL_MS, HOST_SILENCE_TIMEOUT_MS } from './host-away.js';
import type { HostIngest } from './host-ingest.js';
import type { HostInbox } from './host-inbox.js';
import { IngressReader } from './wire-ingress.js';

/** How long acknowledgements of a host's outbox are gathered into one frame. */
export const OUTBOX_ACK_DELAY_MS = 100;

/** How long an inbox entry waits for its acknowledgement before it is sent again. */
export const INBOX_RESEND_MS = 5_000;

/**
 * When the dead-letter file cannot be written the link is dropped, and the host
 * redials and resends straight into the same failure. The drop is held back by
 * this much, doubling per consecutive failure up to the cap, so an unwritable
 * disk is a slow, loud retry rather than a hot loop.
 */
export const DEAD_LETTER_RETRY_BASE_MS = 1_000;
export const DEAD_LETTER_RETRY_MAX_MS = 60_000;

export interface HostSocketContext {
  opts: {
    logger: Logger;
    ingest: HostIngest;
    inbox: HostInbox;
    keepalive?: { pingIntervalMs: number; pongTimeoutMs: number };
    inboxResendMs?: number;
    deadLetterRetryBaseMs?: number;
    hostName?: (hostId: string) => string | undefined;
    chatName?: (chatId: string) => string | undefined;
    onRefused?: (refused: { hostId: string; chatId?: string; message: string }) => void;
  };
  link: { socket: WebSocket | null };
  deadLetterFailures: Map<string, number>;
  deliverInbox(hostId: string, socket: WebSocket, all?: boolean): void;
  handleHostFrame(
    event: WireEvent,
    hostId: string,
  ): Promise<{ why: string | null; done: Promise<boolean> | null }>;
  inject(event: WireEvent, from: string | null): void;
  setStatus(hostId: string, s: 'online' | 'offline'): void;
}

/** Starts the socket's timers and listeners; they end with the socket. */
export function bindHostSocket(ctx: HostSocketContext, socket: WebSocket, hostId: string): void {
  const { link } = ctx;
  // Liveness: any frame or pong counts as a sign of life.
  const { pingIntervalMs, pongTimeoutMs } = ctx.opts.keepalive ?? {
    pingIntervalMs: HOST_PING_INTERVAL_MS,
    pongTimeoutMs: HOST_SILENCE_TIMEOUT_MS,
  };
  let lastAlive = Date.now();
  let lastTick = lastAlive;
  const keepalive = setInterval(() => {
    const now = Date.now();
    const ranLate = now - lastTick > 2 * pingIntervalMs;
    lastTick = now;
    if (ranLate) {
      // This process stalled: what the host sent meanwhile is still unread, so
      // the silence is ours, not the host's.
      lastAlive = now;
    }
    if (Date.now() - lastAlive > pongTimeoutMs) {
      ctx.opts.logger.warn({ hostId, silentMs: Date.now() - lastAlive }, 'host silent; dropping');
      socket.terminate();
      return;
    }
    socket.ping();
  }, pingIntervalMs);
  keepalive.unref();
  socket.on('pong', () => {
    lastAlive = Date.now();
  });

  // What the inbox owes is sent again until acknowledged: a socket that went
  // half-open takes a frame and loses it without saying so.
  const resend = setInterval(
    () => ctx.deliverInbox(hostId, socket),
    ctx.opts.inboxResendMs ?? INBOX_RESEND_MS,
  );
  resend.unref();

  // The outbox position recorded so far on this link, acknowledged a moment
  // later so a burst of events is one acknowledgement.
  let ackThrough = -1;
  let ackTimer: NodeJS.Timeout | null = null;
  // Set once this link failed to keep something it must keep (a record that could
  // not be made durable, a refused frame that could not be set aside). From then
  // on it takes no more frames: a later position acknowledged would vouch for the
  // one that was not kept.
  let broken = false;
  // One flush at a time per link: positions recorded while one is on its way
  // to disk are acknowledged by the next.
  let flushing = false;
  const sendAck = (): void => {
    ackTimer = null;
    if (broken || link.socket !== socket || socket.readyState !== socket.OPEN) return;
    if (flushing) {
      ackTimer = setTimeout(sendAck, OUTBOX_ACK_DELAY_MS);
      ackTimer.unref();
      return;
    }
    flushing = true;
    const through = ackThrough;
    // The record is on disk, and so is the ledger, before the host is told.
    ctx.opts.ingest.flush(hostId, through).then(
      () => {
        flushing = false;
        if (broken || link.socket !== socket || socket.readyState !== socket.OPEN) return;
        socket.send(encode({ type: 'host.outbox_ack', through }));
      },
      (err: unknown) => {
        flushing = false;
        ctx.opts.logger.error(
          { err: (err as Error).message, hostId, through },
          'host outbox: the record could not be made durable; not acknowledging, dropping the link so the host resends',
        );
        broken = true;
        socket.close(1011, 'record write failed');
      },
    );
  };
  const noteRecorded = (position: number): void => {
    ctx.opts.ingest.taken(hostId, position);
    if (position > ackThrough) ackThrough = position;
    if (ackTimer) return;
    ackTimer = setTimeout(sendAck, OUTBOX_ACK_DELAY_MS);
    ackTimer.unref();
  };
  /**
   * A frame the record would not take, set aside whole in the host's dead-letter
   * file and said once per link on the bell. Only that frame is refused: its
   * position is acknowledged so the host's outbox moves on, and nothing else on
   * the link is touched. A link closed over one bad frame would be redialled and
   * refused again, taking every other chat of the host down with it.
   */
  const setAside = (why: string, position: number, raw: unknown, event: WireEvent | null): void => {
    ctx.opts.logger.error(
      { hostId, position, type: event?.type, why },
      'host frame refused: set aside in the dead-letter file and acknowledged, the host carries on',
    );
    const chatId = (event as { chatId?: unknown } | null)?.chatId;
    const host = ctx.opts.hostName?.(hostId) ?? hostId;
    const said =
      typeof chatId === 'string' && chatId.length > 0
        ? `${host} sent updates for ${ctx.opts.chatName?.(chatId) ?? chatId}. They were set aside: ${why}.`
        : `${host} sent an entry the server could not record. It was set aside: ${why}.`;
    try {
      ctx.opts.ingest.deadLetter(
        hostId,
        position,
        raw,
        why,
        typeof chatId === 'string' && chatId.length > 0 ? { chatId, said } : undefined,
      );
    } catch (err) {
      // Not on disk: it must not be acknowledged, or it is lost without a trace.
      ctx.opts.logger.error(
        { err: (err as Error).message, hostId, position },
        'host frame refused and could not be set aside; not acknowledging, dropping the link',
      );
      // Taking no more frames now, but the drop is delayed with a growing backoff.
      broken = true;
      const failures = (ctx.deadLetterFailures.get(hostId) ?? 0) + 1;
      ctx.deadLetterFailures.set(hostId, failures);
      const delay = Math.min(
        DEAD_LETTER_RETRY_MAX_MS,
        (ctx.opts.deadLetterRetryBaseMs ?? DEAD_LETTER_RETRY_BASE_MS) * 2 ** (failures - 1),
      );
      const drop = setTimeout(() => socket.close(1011, 'dead-letter write failed'), delay);
      drop.unref();
      socket.once('close', () => clearTimeout(drop));
      return;
    }
    ctx.deadLetterFailures.delete(hostId);
    reader.once(`set-aside:${typeof chatId === 'string' ? chatId : why}`, () =>
      ctx.opts.onRefused?.({
        hostId,
        ...(typeof chatId === 'string' && chatId.length > 0 ? { chatId } : {}),
        message: said,
      }),
    );
    noteRecorded(position);
  };

  socket.on('close', () => {
    clearInterval(keepalive);
    clearInterval(resend);
    if (ackTimer) clearTimeout(ackTimer);
  });

  // The host can be newer than this server (spec/03 § Forward compatibility):
  // what it added is read past, and said once per link rather than per frame.
  const reader = new IngressReader(ctx.opts.logger, { hostId });
  // Frames are dealt with one after another, so each is dispatched in the order the host sent it. What the
  // record answers later is settled in that order too: an acknowledgement covers every position below it.
  let frames: Promise<void> = Promise.resolve();
  let settled: Promise<void> = Promise.resolve();
  const fail = (err: unknown): void => {
    if (broken) return;
    // A link already detached (the server is closing, or the host re-attached on a newer socket) is not a
    // fault in the record: the write lost the race with the stop, and the host resends. An error line is
    // filed as a bug, so only a failure on the live link is one.
    const detached = link.socket !== socket;
    ctx.opts.logger[detached ? 'warn' : 'error'](
      { err: (err as Error).message, hostId },
      'host frame: the record could not take it; not acknowledging, dropping the link so the host resends',
    );
    broken = true;
    socket.close(1011, 'record write failed');
  };
  const settle = (
    done: Promise<boolean> | null,
    sooner: string | null,
    finish: (refusedWhy: string | null) => void,
  ): void => {
    // `done` is awaited only once earlier frames have settled, or never if the link broke first. A write
    // that fails in that gap would be an unhandled rejection; the chain below still sees and reports it.
    done?.catch(() => undefined);
    settled = settled
      .then(async () => {
        if (broken) return;
        const late = done === null ? false : await done;
        finish(sooner ?? (late ? 'the record would not take it' : null));
      })
      .catch(fail);
  };
  const onFrame = async (buf: Buffer): Promise<void> => {
    // This link's frames wait their turn, and a slow one holds the rest. If another socket has taken over
    // the host meanwhile, what is left here is older than what that one says: a description or a state
    // from the process it replaced would overwrite the newer one. Its outbox entries are not acknowledged,
    // so the host sends them again on the link that took over.
    if (link.socket !== null && link.socket !== socket) {
      reader.once('superseded', () =>
        ctx.opts.logger.warn(
          { hostId },
          'host link replaced by a newer one: frames still queued on the old link are dropped',
        ),
      );
      return;
    }
    let event: WireEvent;
    let outboxPosition: number | null = null;
    let rawInner: unknown = null;
    try {
      const read = reader.read(buf);
      if (read === null) return;
      event = read;
      if (event.type === 'host.outbox') {
        outboxPosition = event.position;
        rawInner = event.event;
      }
    } catch (err) {
      const message = (err as Error).message;
      ctx.opts.logger.error({ err: message, hostId }, 'host frame could not be read; dropped');
      // Every frame is logged; the user is told once per kind of failure per
      // link, not once per frame (a stream of identical notices hides the one
      // that matters).
      reader.once(`refused:${message.slice(0, 200)}`, () =>
        ctx.opts.onRefused?.({
          hostId,
          message: `A frame from ${ctx.opts.hostName?.(hostId) ?? hostId} could not be read and was dropped (${message.slice(0, 120)}).`,
        }),
      );
      return;
    }
    if (outboxPosition !== null) {
      const position = outboxPosition;
      // The wrapped event is a frame in its own right: validated as one.
      const unreadable = (why: string): void =>
        settle(null, null, () => {
          if (ctx.opts.ingest.alreadyTaken(hostId, position)) noteRecorded(position);
          else setAside(why, position, rawInner, null);
        });
      try {
        const inner = reader.read(JSON.stringify(rawInner));
        if (inner === null) {
          // An entry type this server does not know: the host is newer. It is
          // kept whole in the dead-letter file rather than dropped, and said.
          unreadable(
            'an entry type this server does not know yet; the host is newer than the server',
          );
          return;
        }
        event = inner;
      } catch (err) {
        unreadable(`not a valid frame: ${(err as Error).message}`);
        return;
      }
    }
    if (event.type === 'host.inbox_ack') {
      ctx.opts.inbox.ack(hostId, event.epoch, event.through);
      return;
    }
    if (outboxPosition === null) {
      if (isOutboxEvent(event)) {
        // The outbox is the only way a transcript event reaches the record
        // (spec/01 § Host outbox): one sent bare would be kept by nobody. It has
        // no position to acknowledge; it is refused and the link carries on.
        ctx.opts.logger.error(
          { hostId, type: event.type },
          'host sent a transcript event outside its outbox; refused',
        );
        return;
      }
      const bare = await ctx.handleHostFrame(event, hostId);
      if (bare.why !== null) {
        ctx.opts.logger.warn({ hostId, type: event.type, why: bare.why }, 'host frame refused');
      }
      settle(bare.done, null, () => undefined);
      return;
    }
    const position = outboxPosition;
    if (ctx.opts.ingest.alreadyTaken(hostId, position)) {
      // A resend of a position already recorded: the host just did not hear
      // the acknowledgement. Say it again.
      settle(null, null, () => noteRecorded(position));
      return;
    }
    const handled = await ctx.handleHostFrame(event, hostId);
    const framed = event;
    settle(handled.done, handled.why, (why) => {
      if (why === null) noteRecorded(position);
      else setAside(why, position, framed, framed);
    });
  };
  socket.on('message', (raw: WebSocket.RawData) => {
    lastAlive = Date.now();
    if (link.socket !== socket || broken) return;
    const buf = Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer);
    frames = frames.then(() => onFrame(buf)).catch(fail);
  });

  socket.on('close', (code: number, reason: Buffer) => {
    if (link.socket !== socket) return;
    ctx.opts.logger.warn({ hostId, code, reason: reason.toString() }, 'host socket closed');
    link.socket = null;
    ctx.setStatus(hostId, 'offline');
  });

  socket.on('error', (err: Error) => {
    ctx.opts.logger.warn({ err: err.message, hostId }, 'host socket error');
    // `close` follows on its own.
  });
}
