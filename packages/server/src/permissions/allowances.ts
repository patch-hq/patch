import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { Area } from '@patch/wire';
import { writeAtomic } from '../shared-settings/store.js';

const Areas = z.array(Area).nonempty();
type Areas = z.infer<typeof Areas>;
const Stored = z.record(Areas);

/** The areas a person always allowed, chat by chat. A file that cannot be read allows nothing. */
export class Allowances {
  private byChat: ReadonlyMap<string, Areas> = new Map();

  constructor(
    private readonly path: string,
    logger: Pick<Logger, 'error'>,
  ) {
    if (!existsSync(path)) return;
    try {
      this.byChat = new Map(Object.entries(Stored.parse(JSON.parse(readFileSync(path, 'utf8')))));
    } catch (err) {
      logger.error({ err, path }, 'the always-allowed chats could not be read: none is allowed');
    }
  }

  allows(chatId: string, area: Area): boolean {
    return this.byChat.get(chatId)?.includes(area) ?? false;
  }

  allow(chatId: string, area: Area): void {
    if (!this.allows(chatId, area)) this.set(chatId, [...(this.byChat.get(chatId) ?? []), area]);
  }

  /** False when the chat was not allowed it. */
  remove(chatId: string, area: Area): boolean {
    if (!this.allows(chatId, area)) return false;
    this.set(
      chatId,
      this.byChat.get(chatId)!.filter((a) => a !== area),
    );
    return true;
  }

  forget(chatId: string): void {
    if (this.byChat.has(chatId)) this.set(chatId, []);
  }

  list(): { chatId: string; areas: Areas }[] {
    return [...this.byChat].map(([chatId, areas]) => ({ chatId, areas }));
  }

  /** On disk before it is true here, so an allowance taken away cannot come back with a restart. */
  private set(chatId: string, [first, ...rest]: readonly Area[]): void {
    const next = new Map(this.byChat);
    if (first === undefined) next.delete(chatId);
    else next.set(chatId, [first, ...rest]);
    writeAtomic(this.path, JSON.stringify(Object.fromEntries(next)), 0o600);
    this.byChat = next;
  }
}
