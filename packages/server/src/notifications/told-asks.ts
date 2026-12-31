// The asks the user has been told of, by chat. The rows live in the account database, so a restart or a deploy
// does not tell the user again.

import type { Logger } from 'pino';
import type { Database } from '../db/database.js';
import { NEEDS_YOU, type StoredAsks } from './needs-you-ops.js';

const PAGE = 500;

export interface ToldAsksDeps {
  db: Database;
  logger: Pick<Logger, 'error'>;
}

export class ToldAsks {
  private readonly held = new Map<string, string[]>();

  constructor(private readonly deps: ToldAsksDeps) {}

  /** Reads what the database holds. A row that cannot be read is dropped, so its chat is told afresh. */
  async load(): Promise<void> {
    for (let after = ''; ; ) {
      const page = JSON.parse(
        await this.deps.db.read(NEEDS_YOU.page, { after, limit: PAGE }),
      ) as StoredAsks[];
      for (const { chatId, asks } of page) {
        try {
          this.held.set(chatId, JSON.parse(asks) as string[]);
        } catch (err) {
          this.deps.logger.error(
            { chatId, err: (err as Error).message },
            'needs-you: an unreadable row was dropped',
          );
          this.saved(this.deps.db.write(NEEDS_YOU.remove, { chatId }));
        }
      }
      if (page.length < PAGE) return;
      after = page.at(-1)!.chatId;
    }
  }

  get(chatId: string): string[] | undefined {
    return this.held.get(chatId);
  }

  chatIds(): string[] {
    return [...this.held.keys()];
  }

  put(chatId: string, asks: string[]): void {
    this.held.set(chatId, asks);
    this.saved(this.deps.db.write(NEEDS_YOU.put, { chatId, asks: JSON.stringify(asks) }));
  }

  drop(chatId: string): void {
    if (this.held.delete(chatId)) this.saved(this.deps.db.write(NEEDS_YOU.remove, { chatId }));
  }

  /** A write that fails leaves the memory right and the table stale: after a restart that chat is told afresh. */
  private saved(write: Promise<unknown>): void {
    write.catch((err: unknown) => {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: could not save a row');
    });
  }
}
