// The webhook access list, moved into the always-allowed chats once (spec/08 § Chat access).

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Allowances } from './allowances.js';

const AccessFile = z.object({ mode: z.enum(['list', 'any']), chatIds: z.array(z.string()) });

/**
 * Chats on the list are always allowed Webhooks. "Any chat" becomes nothing: it named no chat. `endPending` is
 * told which chats' subscriptions were running. The file goes last, so a server stopped half way does it again.
 */
export function moveWebhookAccess(
  accountDir: string,
  allowances: Allowances,
  endPending: (running: (chatId: string) => boolean) => void,
): void {
  const marker = join(accountDir, 'webhook-access-upgrade');
  if (existsSync(marker)) return;
  const file = join(accountDir, 'webhook-access.json');
  // Unreadable stops the start: read as empty, it would end subscriptions a person allowed.
  const access = existsSync(file)
    ? AccessFile.parse(JSON.parse(readFileSync(file, 'utf8')))
    : { mode: 'list' as const, chatIds: [] };
  if (access.mode === 'list') {
    for (const chatId of access.chatIds) allowances.allow(chatId, 'webhooks');
    endPending((chatId) => access.chatIds.includes(chatId));
  }
  writeFileSync(marker, `${new Date().toISOString()}\n`, 'utf8');
  rmSync(file, { force: true });
}
