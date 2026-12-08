// Removes chat watches when their reason to exist is gone (spec/08 § Chat
// watches): a job with `expiresAt` goes when that time passes, and a job with
// `ownerChatId` goes when that chat is archived or deleted.
//
// A sweep on a timer rather than an event handler: archiving happens on the
// host and reaches the server as a status the registry mirrors, and a sweep
// reads that state as it is, so a missed event or a restart in between cannot
// leave a watch behind. A chat the registry does not know at all is NOT read as
// gone — right after a restart the mirror is empty until each host re-announces
// its chats, and deleting every watch then would be the worse failure.

import type { Logger } from 'pino';
import type { JobsInterface } from './types.js';

export interface ChatWatchReaperDeps {
  jobs: JobsInterface;
  /** The mirrored status of a chat, or undefined when the registry has no row for it. */
  chatStatus: (chatId: string) => 'active' | 'archived' | 'errored' | 'deleted' | undefined;
  logger: Pick<Logger, 'info' | 'warn'>;
  nowMs?: () => number;
  /** Sweep period. Default 30s. */
  intervalMs?: number;
}

export class ChatWatchReaper {
  private timer: NodeJS.Timeout | undefined;
  private readonly nowMs: () => number;

  constructor(private readonly deps: ChatWatchReaperDeps) {
    this.nowMs = deps.nowMs ?? ((): number => Date.now());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), this.deps.intervalMs ?? 30_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One pass. Returns the ids it removed. */
  sweep(): string[] {
    const removed: string[] = [];
    const now = this.nowMs();
    for (const job of this.deps.jobs.list()) {
      let why: string | null = null;
      if (job.expiresAt !== undefined && job.expiresAt <= now) why = 'expired';
      else if (job.ownerChatId !== undefined) {
        const status = this.deps.chatStatus(job.ownerChatId);
        if (status === 'archived' || status === 'deleted') why = `chat ${status}`;
      }
      if (why === null) continue;
      try {
        this.deps.jobs.delete(job.id);
        removed.push(job.id);
        this.deps.logger.info({ jobId: job.id, why }, 'chat-watch: removed');
      } catch (err) {
        this.deps.logger.warn(
          { jobId: job.id, err: (err as Error).message },
          'chat-watch: could not remove',
        );
      }
    }
    return removed;
  }
}
