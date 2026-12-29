// The update chats were allowed, until each knows how it went (spec/11 § Updates). The host installs one and
// speaks to those chats on the strength of this file, so it is named as a copy of a key file, which a chat's agent
// is kept out of (keyGuard.ts). The update record beside it says only how the update went.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { writeFileAtomicSync } from '../atomicWrite.js';
import { chatTokenSecretPath } from '../localKey.js';

const Asked = z
  .object({
    chatIds: z.array(z.string()),
    at: z.number(),
    /** The update they were allowed has begun, so the approval is spent. */
    begun: z.boolean().optional(),
  })
  .strict();
export type Asked = z.infer<typeof Asked>;

export class AskedUpdate {
  private readonly path: string;

  constructor(
    patchHome: string,
    private readonly logger: Logger,
  ) {
    this.path = `${chatTokenSecretPath(patchHome)}.update`;
  }

  get(): Asked | undefined {
    if (!existsSync(this.path)) return undefined;
    try {
      return Asked.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (err) {
      this.logger.error({ err }, 'the update chats asked for cannot be read: it is dropped');
      rmSync(this.path);
      return undefined;
    }
  }

  /** A person allowed `chatId` the update. */
  add(chatId: string, now: number): void {
    const asked = this.get();
    this.set({ chatIds: [...new Set([...(asked?.chatIds ?? []), chatId])], at: asked?.at ?? now });
  }

  begin(): void {
    const asked = this.get();
    if (asked && !asked.begun) this.set({ ...asked, begun: true });
  }

  /** These chats know how it went. */
  answered(chatIds: readonly string[]): void {
    const asked = this.get();
    if (!asked) return;
    const left = asked.chatIds.filter((id) => !chatIds.includes(id));
    if (left.length > 0) this.set({ ...asked, chatIds: left });
    else rmSync(this.path);
  }

  private set(asked: Asked): void {
    writeFileAtomicSync(this.path, JSON.stringify(asked));
  }
}
