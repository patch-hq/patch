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

const File = z.object({ version: z.literal(1), tools: z.array(z.string().min(1)) }).strict();

export class ChatLevels {
  private readonly tools = new Map<string, Set<string>>();

  constructor(private readonly host: PermissionsHost) {}

  private path(chatId: string): string {
    return join(chatDirOf(this.host.metaStore, chatId), 'chat-levels.json');
  }

  private of(chatId: string): Set<string> {
    let tools = this.tools.get(chatId);
    if (tools) return tools;
    tools = new Set();
    if (existsSync(this.path(chatId))) {
      try {
        File.parse(JSON.parse(readFileSync(this.path(chatId), 'utf8'))).tools.forEach((t) =>
          tools!.add(t),
        );
      } catch (err) {
        // Asking again is the safe way to be wrong: what was allowed is lost, nothing more is.
        this.host.logger.error(
          { chatId, err },
          'the tools a chat was allowed could not be read; it will ask again',
        );
      }
    }
    this.tools.set(chatId, tools);
    return tools;
  }

  /** The tools `chatId` may use without asking, oldest first. */
  allowed(chatId: string): string[] {
    return [...this.of(chatId)];
  }

  has(chatId: string, tool: string): boolean {
    return this.of(chatId).has(tool);
  }

  grant(chatId: string, tool: string): void {
    const tools = this.of(chatId);
    tools.add(tool);
    writeFileAtomicSync(this.path(chatId), JSON.stringify({ version: 1, tools: [...tools] }));
  }

  /** Takes back all of it, or one tool's. */
  undo(chatId: string, tool?: string): void {
    const tools = this.of(chatId);
    if (tool === undefined) tools.clear();
    else tools.delete(tool);
    if (tools.size > 0)
      writeFileAtomicSync(this.path(chatId), JSON.stringify({ version: 1, tools: [...tools] }));
    else if (existsSync(this.path(chatId))) unlinkSync(this.path(chatId));
  }
}
