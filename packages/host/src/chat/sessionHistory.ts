import type {
  SessionHistoryCleared,
  SessionHistoryScope,
  SessionHistorySizes,
  SessionHistorySkip,
} from '@patch/wire';
import { chatDirOf } from '../meta.js';
import { eachInSlices } from '../slices.js';
import { HARNESS_TRAITS, harnessOfModel } from '../harnesses.js';
import type { ChatState } from '../chatState.js';
import type { ChatPart } from './context.js';

export type SessionHistoryHost = ChatPart<'peekChat' | 'allChatIds'>;

/** Which chats a scope reaches, by the chat's own status. A deleted chat has none to reach. */
const SCOPE_STATUSES: Record<SessionHistoryScope, ReadonlySet<ChatState['status']>> = {
  archived: new Set(['archived']),
  'archived-and-errored': new Set(['archived', 'errored']),
  'all-idle': new Set(['active', 'archived', 'errored']),
};

/**
 * The provider's own per-chat session data (spec/02 § Session history): how much there is, and clearing it.
 * Patch's record of the chat is never touched, so a cleared chat stays readable; resuming it ends in the
 * lost-session path. What each provider keeps, and how it is removed, is that provider's `HARNESS_TRAITS`.
 */
export class SessionHistory {
  constructor(
    private readonly host: SessionHistoryHost,
    /** Is the chat running, or owed work? Never cleared while it is. */
    private readonly inUse: (chatId: string) => boolean,
  ) {}

  /** Every chat, one at a time in slices that give the loop back; one whose meta cannot be read is logged and left out. */
  private async eachChat(visit: (state: ChatState) => Promise<void>): Promise<void> {
    const { host } = this;
    await eachInSlices(host.allChatIds(), async (chatId) => {
      let state: ChatState | undefined;
      try {
        state = host.peekChat(chatId);
      } catch (err) {
        host.logger.error(
          { chatId, err },
          'session history: a chat whose meta cannot be read is left alone',
        );
        return;
      }
      if (state) await visit(state);
    });
  }

  private traits(state: ChatState) {
    // From the state in hand: asking the chat registry would open every chat the walk visits.
    return HARNESS_TRAITS[harnessOfModel(state.model)];
  }

  /** Bytes of provider session data on this host, by the status of the chat that holds it. */
  async sizes(): Promise<SessionHistorySizes & { unreadable: number }> {
    const sizes = { active: 0, archived: 0, errored: 0, unreadable: 0 };
    await this.eachChat(async (state) => {
      if (state.status === 'deleted') return;
      try {
        sizes[state.status] += await this.traits(state).sessionDataBytes(
          chatDirOf(this.host.metaStore, state.chatId),
        );
      } catch (err) {
        sizes.unreadable += 1;
        this.host.logger.error(
          { chatId: state.chatId, err },
          'session history: size could not be read',
        );
      }
    });
    return sizes;
  }

  /** Clears the data of the chats `wanted` picks. A chat in use is skipped and reported, as is one that fails. */
  private async clearWhere(wanted: (state: ChatState) => boolean): Promise<SessionHistoryCleared> {
    const { host } = this;
    const skipped: SessionHistorySkip[] = [];
    let bytesFreed = 0;
    let chatsCleared = 0;
    await this.eachChat(async (state) => {
      if (!wanted(state)) return;
      const { chatId } = state;
      if (this.inUse(chatId)) {
        skipped.push({ chatId, reason: 'in_use' });
        return;
      }
      try {
        const freed = await this.traits(state).clearSessionData(chatDirOf(host.metaStore, chatId));
        if (freed > 0) {
          bytesFreed += freed;
          chatsCleared += 1;
        }
      } catch (err) {
        skipped.push({ chatId, reason: 'failed', message: (err as Error).message });
        host.logger.error({ chatId, err }, 'session history: clearing a chat failed');
      }
    });
    host.logger.info(
      { bytesFreed, chatsCleared, skipped: skipped.length },
      'session history: cleared',
    );
    return { bytesFreed, chatsCleared, skipped };
  }

  /** `clear` by scope (the settings page's "Clear…"). */
  clear(scope: SessionHistoryScope): Promise<SessionHistoryCleared> {
    const statuses = SCOPE_STATUSES[scope];
    return this.clearWhere((state) => statuses.has(state.status));
  }

  /**
   * Startup (`archivedSessionHistoryDays`): chats archived at or before `cutoff`. An archived chat with no
   * archive time has no age to judge, so it stays.
   */
  clearArchivedBefore(cutoff: number): Promise<SessionHistoryCleared> {
    return this.clearWhere(
      (state) =>
        state.status === 'archived' && state.archivedAt !== null && state.archivedAt <= cutoff,
    );
  }
}
