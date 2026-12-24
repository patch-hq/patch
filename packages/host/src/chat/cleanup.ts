import { rm } from 'node:fs/promises';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import {
  cutoffMs,
  sweepAgentWorktrees,
  WORKTREE_IDLE_DAYS,
  type WorktreeSweepResult,
} from '../cleanup.js';
import { chatDirOf } from '../meta.js';
import { eachInSlices } from '../slices.js';
import type { ChatState } from '../chatState.js';
import type { ChatPart } from './context.js';

export type ChatCleanupHost = ChatPart<
  | 'chatLog'
  | 'contextCapture'
  | 'delegates'
  | 'peekChat'
  | 'allChatIds'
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

  /**
   * Not at rest (a turn running, starting or owed) or with a watch or wake that will run one.
   * A chat that is not loaded has none: a chat with work is on the live list and loaded at start, and
   * one that gains work is added to it and loaded (spec/02 § Chat loading). It is not asked, because
   * asking a chat loads it, and a walk over every chat would then open every chat.
   */
  private inUse(chatId: string): boolean {
    const { pending, chatState } = this.host;
    if (!chatState.loaded(chatId)) return false;
    return !pending.atRest(chatId) || pending.hasScheduledWork(chatId);
  }

  /** Every chat, one at a time in slices that give the loop back; a chat whose meta cannot be read is reported and left alone. */
  private async eachChat(visit: (state: ChatState) => void | Promise<void>): Promise<void> {
    const { host } = this;
    await eachInSlices(host.allChatIds(), async (chatId) => {
      let state: ChatState | undefined;
      try {
        state = host.peekChat(chatId);
      } catch (err) {
        host.logger.error(
          { chatId, err },
          'cleanup: a chat whose meta cannot be read is left alone',
        );
        return;
      }
      if (state) await visit(state);
    });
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
    await this.eachChat(async (state) => {
      if (this.inUse(state.chatId) || !state.sessionId) return;
      const found = host.sessionProbe.hasSession({
        folder: state.folder,
        sessionId: state.sessionId,
        chatDir: chatDirOf(host.metaStore, state.chatId),
      });
      if (found) return;
      await this.remove(state.chatId);
      removed.push(state.chatId);
      host.logger.info(
        { chatId: state.chatId, folder: state.folder, sessionId: state.sessionId },
        'host clean: removed lost chat (transcript gone)',
      );
    });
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
    const chats: string[] = [];
    // What the worktree sweep needs of each chat that stays: where it works, and whether it is busy or recent.
    const remaining: Array<{ folder: string; lastUpdated: number; busy: boolean }> = [];
    await this.eachChat(async (state) => {
      const busy = this.inUse(state.chatId);
      if (!special.has(state.chatId) && !state.pinned && !busy && state.lastUpdated <= cutoff) {
        await this.remove(state.chatId);
        chats.push(state.chatId);
        return;
      }
      remaining.push({ folder: state.folder, lastUpdated: state.lastUpdated, busy });
    });
    if (chats.length > 0) host.logger.info({ count: chats.length }, 'cleanup: removed old chats');
    // Worktrees go on their own, shorter idle cutoff (never longer than the chat one).
    const wtCutoff = Math.max(cutoff, cutoffMs(Date.now(), WORKTREE_IDLE_DAYS));
    const worktrees = await sweepAgentWorktrees({
      folders: remaining.map((s) => s.folder),
      inUse: remaining.filter((s) => s.busy || s.lastUpdated > wtCutoff).map((s) => s.folder),
      cutoff: wtCutoff,
      logger: host.logger,
    });
    return { chats, worktrees };
  }
}
