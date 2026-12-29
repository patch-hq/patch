// A host that refuses a chat the server was holding for it leaves the person's first words with nowhere to go. They
// are written, whole, into a synced new-chat draft (the one a chat that cannot carry on already uses), with the folder,
// host, model and files, so every device has them ready to send once the problem is fixed.

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { ChatInputEvent, DraftAttachmentRef } from '@patch/wire';
import type { DraftAttachmentStore } from './draft-attachments.js';
import type { HeldSpawnStore } from './held-spawns.js';
import type { NewChatDraftStore } from './new-chat-drafts.js';

export interface HeldRefusalDeps {
  spawns: HeldSpawnStore;
  newChatDrafts: NewChatDraftStore;
  newChatAttachments: DraftAttachmentStore;
  /** Where a chat's attachments live once sent into it. */
  attachmentsDir: string;
  /** Where a new-chat draft's files wait. */
  newChatDraftAttachmentsDir: string;
}

export interface Refused {
  chatId: string;
  hostId: string;
  folder: string;
  messages: readonly ChatInputEvent[];
  logger: Pick<Logger, 'error'>;
}

/** The draft's id: one per refused chat, so a refusal heard twice writes it twice over, never two drafts. */
export const refusedDraftId = (chatId: string): string => `draft-refused-${chatId}`;

export type Drafted =
  /** Nothing was written: no one had written anything into the chat. */
  { kind: 'nothing' } | { kind: 'drafted'; draftId: string | null; lost: string[] };

/**
 * Write what the person wrote for a chat the host refused into a new-chat draft: the spawn's own prompt and every
 * unsent message in full, then the files they attached. A file whose bytes are not on the server is named in `lost`
 * rather than dropped without a word.
 */
export function draftRefused(deps: HeldRefusalDeps, refused: Refused): Drafted {
  const spawn = deps.spawns.get(refused.chatId);
  const parts = [spawn?.prompt ?? '', ...refused.messages.map((m) => m.message)].filter(
    (t) => t.trim() !== '',
  );
  const attached = refused.messages.flatMap((m) => m.attachments ?? []);
  if (parts.length === 0 && attached.length === 0) return { kind: 'nothing' };

  const text = parts.join('\n\n');
  // A draft with no text is dropped by the store, so files alone cannot be held this way: said, not hidden.
  if (text.trim() === '')
    return { kind: 'drafted', draftId: null, lost: attached.map((f) => f.name) };

  const draftId = refusedDraftId(refused.chatId);
  const dir = join(deps.newChatDraftAttachmentsDir, draftId);
  const kept: DraftAttachmentRef[] = [];
  const lost: string[] = [];
  for (const a of attached) {
    const from = join(deps.attachmentsDir, refused.chatId, a.id);
    if (!existsSync(from)) {
      refused.logger.error(
        { chatId: refused.chatId, id: a.id },
        'refused spawn: file not on the server',
      );
      lost.push(a.name);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    copyFileSync(from, join(dir, a.id));
    writeFileSync(
      join(dir, `${a.id}.json`),
      JSON.stringify({ name: a.name, mimeType: a.mimeType, kind: a.kind }),
      'utf8',
    );
    kept.push({
      ...a,
      url: `/api/new-chat-drafts/${draftId}/attachment/${a.id}`,
    });
  }
  if (kept.length > 0) deps.newChatAttachments.set(draftId, kept);

  deps.newChatDrafts.set({
    id: draftId,
    hostId: refused.hostId,
    folder: refused.folder,
    text,
    ...(spawn?.model !== undefined ? { model: spawn.model } : {}),
    ...(spawn?.continuedFrom !== undefined ? { continuedFrom: spawn.continuedFrom } : {}),
  });
  return { kind: 'drafted', draftId, lost };
}
