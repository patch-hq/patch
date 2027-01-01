// What a person let a chat do beyond one request ("Let this chat use Bash"): the tools, kept in the chat's own
// directory so that a host restart does not take it back. It is the host's alone, whichever provider asks, because
// each provider's own session allow is lost with its process. Undoing it (the request's record, or the chat's
// list in Settings) is `undo`.

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeFileAtomicSync } from '../atomicWrite.js';
import { chatDirOf } from '../meta.js';
import type { PermissionsHost } from './requests.js';

const Granted = z.object({ tool: z.string().min(1), requestId: z.string().min(1) }).strict();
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
          'the tools a chat was allowed could not be read; it will ask again',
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

  /** The tools `chatId` may use without asking, oldest first. */
  allowed(chatId: string): string[] {
    return this.of(chatId).map((g) => g.tool);
  }

  has(chatId: string, tool: string): boolean {
    return this.of(chatId).some((g) => g.tool === tool);
  }

  /** `requestId` is the request whose answer granted it, which is what a person's Undo names. */
  grant(chatId: string, tool: string, requestId: string): void {
    if (!this.has(chatId, tool)) this.save(chatId, [...this.of(chatId), { tool, requestId }]);
  }

  /** Takes back what `requestId` granted, or all of the chat's if none is named. */
  undo(chatId: string, requestId?: string): void {
    this.save(
      chatId,
      requestId === undefined ? [] : this.of(chatId).filter((g) => g.requestId !== requestId),
    );
  }
}
