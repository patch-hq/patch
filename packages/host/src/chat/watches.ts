import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CHECK_IN_MS,
  DEFAULT_CHECK_IN_PROMPT,
  readProgress,
  type WatchProgress,
  type WatchRecord,
} from '../watch.js';
import type { ChatPart } from './context.js';
import { ChatNotFoundError } from './errors.js';

export type ChatWatchesHost = ChatPart<'lifecycle' | 'pump' | 'startup' | 'watch'>;

/** A chat's durable background tasks (patch_watch): started, listed and stopped for the chat that owns them. */
export class ChatWatches {
  /** The periodic check-in: how often, and the prompt the owning agent is sent. */
  checkIn = { intervalMs: DEFAULT_CHECK_IN_MS, prompt: DEFAULT_CHECK_IN_PROMPT };

  constructor(private readonly host: ChatWatchesHost) {}

  configureCheckIn(cfg: { intervalMs: number; prompt: string }): void {
    if (!(cfg.intervalMs > 0) || cfg.prompt.trim() === '') {
      throw new Error('configureCheckIn: intervalMs must be positive and prompt non-empty');
    }
    this.checkIn = cfg;
  }

  /** `cwd` defaults to the chat's own folder: most watched commands keep building/testing its project. */
  start(
    chatId: string,
    opts: {
      command: string;
      description: string;
      timeoutSec: number;
      checkInSec?: number;
      wakeOnMatch?: string;
      rerunOnReboot?: boolean;
      cwd?: string;
    },
  ): WatchRecord {
    const { host } = this;
    const state = host.chatState.get(chatId);
    const meta = host.metaStore.read(chatId);
    if (!state && !meta) throw new ChatNotFoundError(chatId);
    const cwd = opts.cwd && opts.cwd.length > 0 ? opts.cwd : (state?.folder ?? meta?.folder);
    if (!cwd) throw new Error(`startWatch: could not resolve a cwd for chat ${chatId}`);
    const rec = host.watch.start({ ...opts, chatId, cwd });
    host.logger.info({ chatId, taskId: rec.taskId }, 'watch: started');
    // spec/02 § Background task completions — a launch starts work the turn will not wait for, so the
    // sidebar's count must move NOW, not at the next turn settle.
    host.emitState(chatId);
    return rec;
  }

  /** Every watch this chat has running or recently ended (patch_watch_list). */
  list(chatId: string): (WatchRecord & WatchProgress & { nextCheckInAt?: number })[] {
    const { watch } = this.host;
    return watch.list(chatId).map((rec) => ({
      ...rec,
      ...readProgress(rec.outputFile),
      ...(rec.status === 'running' ? { nextCheckInAt: watch.nextCheckInAt(rec) } : {}),
    }));
  }

  /** Kill a running task's whole process group (patch_watch_stop). */
  stop(chatId: string, taskId: string): boolean {
    const stopped = this.host.watch.stop(chatId, taskId);
    // The count must drop the moment a kill actually lands, not wait for the chat's next turn to settle.
    if (stopped) this.host.emitState(chatId);
    return stopped;
  }

  /**
   * Deliver a watch's completion into its chat as a new turn. Lazy-hydrates a chat that's on disk but
   * not in memory; drops silently if the chat was deleted.
   */
  async deliver(chatId: string, message: string): Promise<void> {
    const { host } = this;
    if (!host.startup.ensureLoaded(chatId)) {
      host.logger.warn({ chatId }, 'watch: chat gone, dropping completion');
      return;
    }
    // A chat the user hid to wait for this event comes back when it happens (spec/04 § Hidden).
    if (host.chatState.get(chatId)?.hidden && host.metaStore.read(chatId)?.hiddenByUser === true) {
      await host.lifecycle.setHidden(chatId, false);
    }
    await host.pump.sendInput({ chatId, message, localId: randomUUID(), origin: 'machine' });
  }
}
