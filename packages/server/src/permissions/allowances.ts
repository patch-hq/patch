import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { Area } from '@patch/wire';
import { writeAtomic } from '../shared-settings/store.js';

const Stored = z.record(z.array(Area).nonempty());

/** The areas a person always allowed, chat by chat. A file that cannot be read allows nothing. */
export class Allowances {
  private readonly byChat: Map<string, ReadonlySet<Area>>;

  constructor(
    private readonly path: string,
    logger: Pick<Logger, 'error'>,
  ) {
    this.byChat = new Map();
    if (!existsSync(path)) return;
    try {
      const stored = Stored.parse(JSON.parse(readFileSync(path, 'utf8')));
      for (const [chatId, areas] of Object.entries(stored)) this.byChat.set(chatId, new Set(areas));
    } catch (err) {
      logger.error({ err, path }, 'the always-allowed chats could not be read: none is allowed');
    }
  }

  allows(chatId: string, area: Area): boolean {
    return this.byChat.get(chatId)?.has(area) ?? false;
  }

  allow(chatId: string, area: Area): void {
    this.set(chatId, new Set([...(this.byChat.get(chatId) ?? []), area]));
  }

  /** False when the chat was not allowed it. */
  remove(chatId: string, area: Area): boolean {
    if (!this.allows(chatId, area)) return false;
    this.set(chatId, new Set([...this.byChat.get(chatId)!].filter((a) => a !== area)));
    return true;
  }

  forget(chatId: string): void {
    if (this.byChat.has(chatId)) this.set(chatId, new Set());
  }

  list(): { chatId: string; areas: Area[] }[] {
    return [...this.byChat].map(([chatId, areas]) => ({ chatId, areas: [...areas] }));
  }

  /** On disk before it is true here, so an allowance taken away cannot come back with a restart. */
  private set(chatId: string, areas: ReadonlySet<Area>): void {
    const next = new Map(this.byChat);
    if (areas.size === 0) next.delete(chatId);
    else next.set(chatId, areas);
    writeAtomic(
      this.path,
      JSON.stringify(Object.fromEntries([...next].map(([id, a]) => [id, [...a]]))),
      0o600,
    );
    if (areas.size === 0) this.byChat.delete(chatId);
    else this.byChat.set(chatId, areas);
  }
}
