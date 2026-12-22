import { rm } from 'node:fs/promises';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import {
  cutoffMs,
  sweepAgentWorktrees,
  WORKTREE_IDLE_DAYS,
  type WorktreeSweepResult,
} from '../cleanup.js';
import { chatDirOf } from '../meta.js';
import type { ChatPart } from './context.js';

export type ChatCleanupHost = ChatPart<
  | 'chatLog'
  | 'contextCapture'
  | 'delegates'
  | 'listAll'
  | 'pending'
  | 'sessionProbe'
  | 'startup'
  | 'turnControl'
>;

/** Takes chats off the host: the ones Claude Code has lost, and the ones idle past the retention period. */
export class ChatCleanup {
  constructor(private readonly host: ChatCleanupHost) {}

  private async remove(chatId: string): Promise<void> {
    const { host } = this;
    host.chatLog.close(chatId);
    await rm(chatDirOf(host.metaStore, chatId), { recursive: true, force: true });
    host.turnControl.forget(chatId);
    host.chatState.delete(chatId);
    host.contextCapture.forget(chatId);
    host.startup.hydratedFromDisk.delete(chatId);
  }

  /** Not at rest (a turn running, starting or owed) or with a watch or wake that will run one. */
  private inUse(chatId: string): boolean {
    const { pending } = this.host;
    return !pending.atRest(chatId) || pending.hasScheduledWork(chatId);
  }

  /**
   * `patch host clean` (spec/02-host.md ## CLI, spec/13 § Subcommands): remove the chats Claude Code
   * has lost — one that captured a session id whose transcript no longer exists, so it can never
   * resume. A chat is removed only when that is positively established, never on a probe error.
   * Returns the removed chatIds.
   */
  async cleanStaleChats(): Promise<{ removed: string[] }> {
    const { host } = this;
    const removed: string[] = [];
    for (const state of host.listAll()) {
      if (this.inUse(state.chatId) || !state.sessionId) continue;
      const found = host.sessionProbe.hasSession({
        folder: state.folder,
        sessionId: state.sessionId,
        chatDir: chatDirOf(host.metaStore, state.chatId),
      });
      if (found) continue;
      await this.remove(state.chatId);
      removed.push(state.chatId);
      host.logger.info(
        { chatId: state.chatId, folder: state.folder, sessionId: state.sessionId },
        'host clean: removed lost chat (transcript gone)',
      );
    }
    return { removed };
  }

  /**
   * Startup cleanup (`cleanupPeriodDays`): delete the logs of chats idle since before `cutoff`, then
   * sweep idle, clean, pushed worktrees of any location (shorter cutoff). Pinned chats, the special
   * threads and anything running (a turn, a watch, a delegate) stay.
   */
  async cleanupOldData(
    cutoff: number,
  ): Promise<{ chats: string[]; worktrees: WorktreeSweepResult }> {
    const { host } = this;
    const special = new Set<string>(Object.values(SPECIAL_THREAD_IDS));
    const all = host.listAll();
    const chats: string[] = [];
    for (const state of all) {
      if (special.has(state.chatId) || state.pinned) continue;
      if (this.inUse(state.chatId) || state.lastUpdated > cutoff) continue;
      await this.remove(state.chatId);
      chats.push(state.chatId);
    }
    if (chats.length > 0) host.logger.info({ count: chats.length }, 'cleanup: removed old chats');
    const gone = new Set(chats);
    const remaining = all.filter((s) => !gone.has(s.chatId));
    // Worktrees go on their own, shorter idle cutoff (never longer than the chat one).
    const wtCutoff = Math.max(cutoff, cutoffMs(Date.now(), WORKTREE_IDLE_DAYS));
    const worktrees = await sweepAgentWorktrees({
      folders: remaining.map((s) => s.folder),
      inUse: remaining
        .filter((s) => this.inUse(s.chatId) || s.lastUpdated > wtCutoff)
        .map((s) => s.folder),
      cutoff: wtCutoff,
      logger: host.logger,
    });
    return { chats, worktrees };
  }
}
