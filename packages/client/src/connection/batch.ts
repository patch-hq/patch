import type { WireEvent } from '@patch/wire';
import type { StreamSink } from './registry.js';

/** How long an inbound chat event waits so a burst commits once (about one frame). */
export const STORE_BATCH_MS = 16;

/**
 * Holds chat events for up to one frame and commits them to their sink in arrival order. A history page
 * delivers hundreds of events at once; a commit per event re-rendered the whole transcript per message.
 */
export class Batcher {
  private readonly queues = new Map<StreamSink, WireEvent[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly outcome: {
      committed(batch: WireEvent[]): void;
      failed(error: Error): void;
    },
  ) {}

  push(event: WireEvent, sink: StreamSink): void {
    if (sink.observe?.(event) === false) return;
    const queue = this.queues.get(sink);
    if (queue) queue.push(event);
    else this.queues.set(sink, [event]);
    this.timer ??= setTimeout(() => this.flush(), STORE_BATCH_MS);
  }

  /** Commit everything gathered so far. Received events are never dropped, so closing flushes too. */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const queues = [...this.queues];
    this.queues.clear();
    for (const [sink, batch] of queues) {
      try {
        sink.apply(batch);
      } catch (error) {
        this.outcome.failed(error as Error);
        continue;
      }
      this.outcome.committed(batch);
      sink.afterApply?.(batch);
    }
  }
}
