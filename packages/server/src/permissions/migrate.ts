// The webhook access list, moved into the always-allowed chats once (spec/08 § Agents and webhooks).

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Allowances } from './allowances.js';

const AccessFile = z.object({ mode: z.enum(['list', 'any']), chatIds: z.array(z.string()) });

/**
 * Chats on the list are always allowed Webhooks. "Any chat" becomes nothing: it named no chat. `endPending` is
 * told which chats' subscriptions were running. The file goes last, so a server stopped half way does it again.
 *
 * A file that cannot be read says nothing about who was allowed: nobody is allowed, no subscription is ended, and
 * the file is kept under another name to be looked at.
 */
export function moveWebhookAccess(
  accountDir: string,
  allowances: Allowances,
  endPending: (running: (chatId: string) => boolean) => void,
  logger: Pick<Logger, 'error'>,
): void {
  const marker = join(accountDir, 'webhook-access-upgrade');
  if (existsSync(marker)) return;
  const file = join(accountDir, 'webhook-access.json');
  const done = () => writeFileSync(marker, `${new Date().toISOString()}\n`, 'utf8');
  let access: z.infer<typeof AccessFile> = { mode: 'list', chatIds: [] };
  try {
    if (existsSync(file)) access = AccessFile.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (err) {
    const kept = `${file}.unreadable`;
    logger.error(
      { err, kept },
      'the old webhook access list cannot be read: no chat was allowed Webhooks from it, and it is kept',
    );
    // Before the file moves: a start between the two would find no list and end every subscription.
    done();
    renameSync(file, kept);
    return;
  }
  if (access.mode === 'list') {
    for (const chatId of access.chatIds) allowances.allow(chatId, 'webhooks');
    endPending((chatId) => access.chatIds.includes(chatId));
  }
  done();
  rmSync(file, { force: true });
}
