// What the server itself changes about a chat, apart from what a host reports.

import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { spawnedRow } from './chat-row.js';
import { applyPersonChange } from './person-changes.js';
import type { ChatSummary } from '@patch/wire';

export interface EditTarget {
  open(chatId: string): Promise<ChatSummary | undefined>;
  put(next: ChatSummary): Promise<ChatSummary>;
  eventOf(row: ChatSummary): ChatStateEvent;
  rehomed(chatId: string, hostId: string): void;
  now(): number;
}

export class ServerEdits {
  constructor(private readonly t: EditTarget) {}

  async rehome(chatId: string, hostId: string, folder: string): Promise<ChatStateEvent | null> {
    const row = await this.t.open(chatId);
    if (!row) return null;
    this.t.rehomed(chatId, hostId);
    return this.t.eventOf(await this.t.put({ ...row, hostId, folder }));
  }

  /** A person's archive, delete, pin, snooze or hide, which the host has yet to apply: the chat's `chat.state` to send, or null if nothing moved. */
  async changeByPerson(chatId: string, event: WireEvent): Promise<ChatStateEvent | null> {
    const row = await this.t.open(chatId);
    if (!row) return null;
    const next = applyPersonChange(row, event, this.t.now());
    return next === row ? null : this.t.eventOf(await this.t.put(next));
  }

  async setMessageCount(chatId: string, count: number): Promise<void> {
    const row = await this.t.open(chatId);
    if (row && row.messageCount !== count) await this.t.put({ ...row, messageCount: count });
  }

  async linkContinuation(newChatId: string, oldChatId: string): Promise<ChatStateEvent[]> {
    const [fresh, old] = await Promise.all([this.t.open(newChatId), this.t.open(oldChatId)]);
    if (!fresh) throw new Error(`linkContinuation: unknown chat ${newChatId}`);
    if (!old) throw new Error(`linkContinuation: unknown chat ${oldChatId}`);
    const stored = await Promise.all([
      this.t.put({ ...fresh, continuedFrom: oldChatId }),
      this.t.put({ ...old, continuedIn: newChatId }),
    ]);
    return stored.map((row) => this.t.eventOf(row));
  }

  /** The row of a chat whose spawn waits in the inbox of an offline host; the host's `chat.spawned` finds it there and leaves it. */
  async holdSpawn(spawn: {
    chatId: string;
    hostId: string;
    folder: string;
    localId: string | undefined;
    hidden: boolean;
  }): Promise<ChatStateEvent> {
    const row = {
      ...spawnedRow(spawn, null, this.t.now()),
      hidden: spawn.hidden,
      spawnHeld: true as const,
    };
    return this.t.eventOf(
      await this.t.put(spawn.localId === undefined ? row : { ...row, spawnLocalId: spawn.localId }),
    );
  }

  /** A held spawn the host has now refused is the host's no more: false when the chat was not waiting on one. */
  async releaseHeldSpawn(chatId: string): Promise<boolean> {
    const row = await this.t.open(chatId);
    if (row?.spawnHeld !== true) return false;
    const { spawnHeld: _held, ...released } = row;
    await this.t.put(released);
    return true;
  }

  async recordSpawnLocalId(chatId: string, localId: string): Promise<void> {
    const row = await this.t.open(chatId);
    if (!row) throw new Error(`recordSpawnLocalId: unknown chat ${chatId}`);
    await this.t.put({ ...row, spawnLocalId: localId });
  }
}
