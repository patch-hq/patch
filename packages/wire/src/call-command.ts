// A surface changes a call by sending a command through the server to the call's
// host (spec/07 § A call is a record), not by a frame on the audio socket, which
// may be down. The command is held until the server says it has handed it on
// (`call.ack`), and sent again on a fixed interval and whenever the link is back.
// Every command is safe to deliver twice: the host finds the call already as asked.

import type { CallCommandEvent } from './call-model.js';

/** How often an unanswered command is sent again. */
export const CALL_COMMAND_RETRY_MS = 5_000;

/** What a surface asks for; the server adds who is asking. */
export type CallRequest = Omit<
  CallCommandEvent,
  'type' | 'requestId' | 'surfaceId' | 'surfaceKind'
>;

export interface CallCommandOutboxOptions {
  /** Send on the surface's server channel; throws when it is not open. */
  send: (event: CallCommandEvent) => void;
  retryMs?: number;
}

interface Pending {
  event: CallCommandEvent;
  timer: ReturnType<typeof setTimeout> | null;
}

export class CallCommandOutbox {
  private readonly pending = new Map<string, Pending>();
  private seq = 0;

  constructor(private readonly opts: CallCommandOutboxOptions) {}

  /** Ask: send now and hold until the server answers. */
  request(request: CallRequest): void {
    const requestId = `${request.op}-${Date.now().toString(36)}-${this.seq++}`;
    const entry: Pending = { event: { type: 'call.command', requestId, ...request }, timer: null };
    this.pending.set(requestId, entry);
    this.deliver(entry);
  }

  /** The server handed the command on. */
  acked(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.pending.delete(requestId);
  }

  /** The link is back: send every command still unanswered, in the order they were asked. */
  onReconnect(): void {
    for (const entry of this.pending.values()) this.deliver(entry);
  }

  size(): number {
    return this.pending.size;
  }

  reset(): void {
    for (const entry of this.pending.values()) if (entry.timer !== null) clearTimeout(entry.timer);
    this.pending.clear();
  }

  private deliver(entry: Pending): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    try {
      this.opts.send(entry.event);
    } catch {
      // The channel is down: the command stays held, and the timer or the reconnect sends it.
    }
    entry.timer = setTimeout(() => {
      if (this.pending.get(entry.event.requestId) === entry) this.deliver(entry);
    }, this.opts.retryMs ?? CALL_COMMAND_RETRY_MS);
  }
}
