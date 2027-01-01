import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { SettingGroup } from '@patch/wire/access';
import { writeAtomic } from '../shared-settings/store.js';

const Stored = z.record(z.array(SettingGroup).nonempty());

/** The groups a person let a chat act in without asking, chat by chat. A file that cannot be read allows nothing. */
export class Levels {
  private byChat: ReadonlyMap<string, readonly SettingGroup[]> = new Map();

  constructor(
    private readonly path: string,
    logger: Pick<Logger, 'error'>,
  ) {
    if (!existsSync(path)) return;
    try {
      this.byChat = new Map(Object.entries(Stored.parse(JSON.parse(readFileSync(path, 'utf8')))));
    } catch (err) {
      logger.error({ err, path }, 'what chats were allowed could not be read: none is allowed');
    }
  }

  has(chatId: string, group: SettingGroup): boolean {
    return this.byChat.get(chatId)?.includes(group) ?? false;
  }

  give(chatId: string, group: SettingGroup): void {
    if (!this.has(chatId, group)) this.set(chatId, [...(this.byChat.get(chatId) ?? []), group]);
  }

  /** False when the chat was not allowed it. */
  take(chatId: string, group: SettingGroup): boolean {
    if (!this.has(chatId, group)) return false;
    this.set(
      chatId,
      this.byChat.get(chatId)!.filter((g) => g !== group),
    );
    return true;
  }

  forget(chatId: string): void {
    if (this.byChat.has(chatId)) this.set(chatId, []);
  }

  list(): { chatId: string; groups: readonly SettingGroup[] }[] {
    return [...this.byChat].map(([chatId, groups]) => ({ chatId, groups }));
  }

  groupsOf(chatId: string): readonly SettingGroup[] {
    return this.byChat.get(chatId) ?? [];
  }

  /** On disk before it is true here, so a level taken away cannot come back with a restart. */
  private set(chatId: string, groups: readonly SettingGroup[]): void {
    const next = new Map(this.byChat);
    if (groups.length === 0) next.delete(chatId);
    else next.set(chatId, groups);
    writeAtomic(this.path, JSON.stringify(Object.fromEntries(next)), 0o600);
    this.byChat = next;
  }
}
