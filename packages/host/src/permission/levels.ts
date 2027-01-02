// What a person let a chat do beyond one request ("Let this chat run commands"): the families, kept in the chat's own
// directory so that a host restart does not take it back. It is the host's alone, whichever provider asks, because
// each provider's own session allow is lost with its process. Undoing it (from the request's record) is `undo`.

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeFileAtomicSync } from '../atomicWrite.js';
import { chatDirOf } from '../meta.js';
import type { PermissionsHost } from './requests.js';

/** `key` is what `levelKeyOf` says: a request, or a connected server by its identity. */
const Granted = z
  .object({
    key: z.string().min(1),
    requestId: z.string().min(1),
    /** Given in a turn outside content started, so it counts in those too. */
    restricted: z.literal(true).optional(),
  })
  .strict();
const File = z.object({ version: z.literal(1), granted: z.array(Granted) }).strict();
type Granted = z.infer<typeof Granted>;

export class ChatLevels {
  private readonly granted = new Map<string, Granted[]>();

  constructor(private readonly host: PermissionsHost) {}

  private path(chatId: string): string {
    return join(chatDirOf(this.host.metaStore, chatId), 'chat-levels.json');
  }

  private of(chatId: string): Granted[] {
    let list = this.granted.get(chatId);
    if (list) return list;
    list = [];
    if (existsSync(this.path(chatId))) {
      try {
        list.push(...File.parse(JSON.parse(readFileSync(this.path(chatId), 'utf8'))).granted);
      } catch (err) {
        // Asking again is the safe way to be wrong: what was allowed is lost, nothing more is.
        this.host.logger.error(
          { chatId, err },
          'what a chat was allowed could not be read; it will ask again',
        );
      }
    }
    this.granted.set(chatId, list);
    return list;
  }

  private save(chatId: string, list: Granted[]): void {
    this.granted.set(chatId, list);
    if (list.length > 0) {
      writeFileAtomicSync(this.path(chatId), JSON.stringify({ version: 1, granted: list }));
    } else if (existsSync(this.path(chatId))) unlinkSync(this.path(chatId));
  }

  /** `restricted`: outside content started the turn that asks. */
  has(chatId: string, key: string, restricted: boolean): boolean {
    return this.of(chatId).some((g) => g.key === key && (!restricted || g.restricted === true));
  }

  /** `requestId` is the request whose answer granted it, which is what a person's Undo names. */
  grant(chatId: string, key: string, requestId: string, restricted: boolean): void {
    if (this.has(chatId, key, restricted)) return;
    const given = { key, requestId, ...(restricted ? { restricted: true as const } : {}) };
    this.save(chatId, [...this.of(chatId), given]);
  }

  /** Takes back what `requestId` granted. */
  undo(chatId: string, requestId: string): void {
    this.save(
      chatId,
      this.of(chatId).filter((g) => g.requestId !== requestId),
    );
  }
}
