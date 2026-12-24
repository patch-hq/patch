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
   * Is this chat holding work? A loaded chat is asked directly. One that is not loaded is asked the question the
   * live list's full scan asks (`Startup.owesWork`): normally it has none, but one that owes work and is missing from
   * the list must not be removed. Neither opens the chat, which a walk over every chat could not afford.
   */
  private inUse(chatId: string): boolean {
    const { pending, chatState, startup, metaStore } = this.host;
    if (chatState.loaded(chatId))
      return !pending.atRest(chatId) || pending.hasScheduledWork(chatId);
    const meta = metaStore.read(chatId);
    // No meta to ask about: nothing is established, so the chat is left alone.
    return meta === undefined || startup.owesWork(meta);
  }

  /** Folders of the loaded chats that are in use right now; asked at each worktree decision, not once at the start of the walk. */
  private busyFolders(): string[] {
    const { chatState, pending } = this.host;
    return chatState
      .list()
      .filter((c) => !pending.atRest(c.chatId) || pending.hasScheduledWork(c.chatId))
      .map((c) => c.folder);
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
      if (!state.sessionId) return;
      const found = host.sessionProbe.hasSession({
        folder: state.folder,
        sessionId: state.sessionId,
        chatDir: chatDirOf(host.metaStore, state.chatId),
      });
      if (found || this.inUse(state.chatId)) return;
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
    // Where each chat that stays works: the worktree sweep keeps the folder of a recent chat, and of an old one kept for its work.
    const remaining: Array<{ folder: string; lastUpdated: number; keptForWork: boolean }> = [];
    await this.eachChat(async (state) => {
      const old = !special.has(state.chatId) && !state.pinned && state.lastUpdated <= cutoff;
      if (old && !this.inUse(state.chatId)) {
        await this.remove(state.chatId);
        chats.push(state.chatId);
        return;
      }
      remaining.push({ folder: state.folder, lastUpdated: state.lastUpdated, keptForWork: old });
    });
    if (chats.length > 0) host.logger.info({ count: chats.length }, 'cleanup: removed old chats');
    // Worktrees go on their own, shorter idle cutoff (never longer than the chat one).
    const wtCutoff = Math.max(cutoff, cutoffMs(Date.now(), WORKTREE_IDLE_DAYS));
    const worktrees = await sweepAgentWorktrees({
      folders: remaining.map((s) => s.folder),
      inUse: () => [
        ...remaining.filter((s) => s.keptForWork || s.lastUpdated > wtCutoff).map((s) => s.folder),
        ...this.busyFolders(),
      ],
      cutoff: wtCutoff,
      logger: host.logger,
    });
    return { chats, worktrees };
  }
}
