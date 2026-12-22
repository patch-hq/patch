import type { ChatStatusInfo, WireEvent } from '@patch/wire';
import type { ChatStatusFeed } from '../../src/jobs/dispatch-types.js';

/** The server's chat statuses as the dispatcher is given them: set, told, and a host's sync announced. */
export class StatusFeed implements ChatStatusFeed {
  /** Chats a spawn was sent for, and the job each is for. */
  readonly spawns = new Map<string, { jobId: string; owesFirstTurn: boolean }>();
  private readonly known = new Map<string, ChatStatusInfo>();
  private readonly told = new Set<(e: { chatId: string; chatStatus?: ChatStatusInfo }) => void>();
  private readonly synced = new Set<(hostId: string) => void>();

  onStatus(listener: (e: { chatId: string; chatStatus?: ChatStatusInfo }) => void): () => void {
    this.told.add(listener);
    return () => this.told.delete(listener);
  }

  onHostSynced(listener: (hostId: string) => void): () => void {
    this.synced.add(listener);
    return () => this.synced.delete(listener);
  }

  status(chatId: string): ChatStatusInfo | undefined {
    return this.known.get(chatId);
  }

  expectSpawn(chatId: string, spawn: { jobId: string; owesFirstTurn: boolean }): void {
    this.spawns.set(chatId, spawn);
  }

  jobOf(chatId: string): string | null {
    return this.spawns.get(chatId)?.jobId ?? null;
  }

  /** The chat reads this way, and everyone is told. */
  set(chatId: string, state: ChatStatusInfo['state'], extra: Partial<ChatStatusInfo> = {}): void {
    const chatStatus = { state, since: 0, ...extra } as ChatStatusInfo;
    this.known.set(chatId, chatStatus);
    for (const l of [...this.told]) l({ chatId, chatStatus });
  }

  /** The chat reads this way and nobody is told: what the roster kept across a restart. */
  know(chatId: string, state: ChatStatusInfo['state']): void {
    this.known.set(chatId, { state, since: 0 } as ChatStatusInfo);
  }

  /** A `chat.state` frame whose status is the server's: it is set and told. */
  emit(event: WireEvent): void {
    if (event.type === 'chat.state' && event.chatStatus) {
      this.set(event.chatId, event.chatStatus.state, event.chatStatus);
    }
  }

  sync(hostId: string): void {
    for (const l of [...this.synced]) l(hostId);
  }
}
