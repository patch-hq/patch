import type { ChatRunningEvent, RunningItem } from '@patch/wire';
import type { ChatPart } from './context.js';
import { ChatNotFoundError } from './errors.js';
import { KeyedTimers } from './keyedTimers.js';

/** Ended items kept per chat, newest first: enough to look back at, never a log. */
export const MAX_ENDED_ITEMS = 10;
const QUIET_PUBLISH_MS = 15_000;

export type RunningWorkHost = ChatPart<
  'delegates' | 'watches' | 'strays' | 'startup',
  'runningQuietMs'
>;

const isLive = (i: RunningItem): boolean => i.endedAt === undefined;

/**
 * What is running in each chat (spec/02 § Running work): the host's agents,
 * `patch_watch` tasks and stray processes, as one list. Each owner keeps its own
 * state and says here when it changed; this publishes the whole list when it
 * differs from the last one sent, and the sidebar's counts come from the same
 * sources, so they cannot disagree with it.
 */
export class RunningWork {
  /** The last list published per chat; a chat with nothing running has no entry. */
  private readonly published = new Map<string, ChatRunningEvent>();
  private readonly timers = new KeyedTimers();

  constructor(private readonly host: RunningWorkHost) {}

  dispose(): void {
    this.timers.dispose();
  }

  /**
   * The host has loaded its chats. Nothing has changed since it started, so
   * nothing would say that a chat already has work running: each source names
   * its live chats and they publish now, so a reconnect has lists to resend.
   */
  start(): void {
    const chats = new Set([
      ...this.host.delegates.liveParents(),
      ...this.host.watches.liveChatIds(),
    ]);
    for (const chatId of chats) if (this.host.startup.ensureLoaded(chatId)) this.publish(chatId);
    void this.host.strays.scan();
  }

  /**
   * `chatId`'s running work may have changed. `quiet` is for progress that only
   * moves what the list says (a watch's last line, an agent's last activity):
   * it is looked at once in a while rather than every time it happens.
   */
  changed(chatId: string, opts: { quiet?: boolean } = {}): void {
    if (!opts.quiet) {
      this.timers.clear(chatId);
      this.publish(chatId);
    } else if (!this.timers.has(chatId)) {
      this.timers.set(chatId, this.host.opts.runningQuietMs ?? QUIET_PUBLISH_MS, () =>
        this.publish(chatId),
      );
    }
  }

  /** The chat's list: live items newest first, then the most recent ended. */
  items(chatId: string): RunningItem[] {
    const all = [
      ...this.host.delegates.runningItems(chatId),
      ...this.host.watches.runningItems(chatId),
      ...this.host.strays.items(chatId),
    ];
    const live = all.filter(isLive).sort((a, b) => b.startedAt - a.startedAt);
    const ended = all
      .filter((i) => !isLive(i))
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
      .slice(0, MAX_ENDED_ITEMS);
    return [...live, ...ended];
  }

  /** What the sidebar shows of a chat: how many items are live, and how many of them are agents. */
  counts(chatId: string): { running: number; agents: number } {
    const agents = this.host.delegates.liveCount(chatId);
    return {
      running: agents + this.host.watches.liveCount(chatId) + this.host.strays.liveCount(chatId),
      agents,
    };
  }

  /** Stop one item, whoever owns it. Throws when it is not a running item of the chat. */
  async stop(chatId: string, itemId: string): Promise<void> {
    if (!this.host.chatState.has(chatId)) throw new ChatNotFoundError(chatId);
    const item = this.items(chatId).find((i) => i.id === itemId);
    if (!item?.canStop) throw new Error(`nothing running with id ${itemId} in this chat`);
    const stopped =
      item.kind === 'agent'
        ? await this.host.delegates.stop(chatId, itemId)
        : item.kind === 'watch'
          ? this.host.watches.stop(chatId, itemId)
          : await this.host.strays.stop(chatId, itemId);
    if (!stopped) throw new Error(`${item.kind} ${itemId} had already ended`);
  }

  /** Every non-empty list, for a server that has just reconnected. */
  snapshot(): ChatRunningEvent[] {
    return [...this.published.values()];
  }

  private publish(chatId: string): void {
    if (!this.host.chatState.loaded(chatId)) return;
    const items = this.items(chatId);
    const problem = this.host.strays.problems(chatId);
    const ev: ChatRunningEvent = {
      type: 'chat.running',
      chatId,
      items,
      ...(problem !== undefined ? { problems: [{ kind: 'process', message: problem }] } : {}),
    };
    const before = this.published.get(chatId);
    const nothing = items.length === 0 && problem === undefined;
    if (before === undefined ? nothing : JSON.stringify(before) === JSON.stringify(ev)) return;
    if (items.length === 0 && problem === undefined) this.published.delete(chatId);
    else this.published.set(chatId, ev);
    this.host.events.emit(ev);
    if (items.filter(isLive).length !== (before?.items.filter(isLive).length ?? 0)) {
      this.host.emitState(chatId);
    }
  }
}
