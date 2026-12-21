// The lifecycle actions on one chat (spec/04 § Lifecycle): archive, unarchive, soft-delete, restore, hide and
// show, with the checks each makes. The single-chat routes and the bulk action both call these, so a chat is
// refused for the same reasons whichever way it was asked for.
import { isReservedSpecialThread } from '@patch/wire';
import type { ChatRoutesDeps } from './chat-routes/index.js';
import type { HostLink } from './host-link.js';
import type { ChatState } from './chat-state.js';
import { discardComposerDraftAttachments } from './attachments.js';

export type LifecycleDeps = Pick<
  ChatRoutesDeps,
  | 'hostLink'
  | 'roster'
  | 'chatState'
  | 'composerDrafts'
  | 'composerAttachments'
  | 'attachmentsDir'
  | 'dropHeld'
>;

/** Why an action was not done; `message` is what the single-chat route answers with. */
export type Refusal =
  | { reason: 'unknown_chat' }
  | { reason: 'reserved_special_thread'; message: string }
  | { reason: 'not_applicable'; message: string };

/**
 * Archive or unarchive. Reserved special threads hold fixed sidebar slots and have no "off the home screen" state
 * (spec/06 § Disabled), so archiving one is refused here, not only on the host: the request is fire-and-forget and
 * a host-side refusal would still read as success. A chat that is running is stopped as it is archived.
 */
export async function archiveChat(
  deps: { hostLink: Pick<HostLink, 'send'>; chatState: Pick<ChatState, 'open'> },
  surfaceId: string,
  chatId: string,
  archived: boolean,
): Promise<Refusal | null> {
  if (archived && isReservedSpecialThread(chatId)) {
    return {
      reason: 'reserved_special_thread',
      message: `cannot archive reserved special thread: ${chatId}`,
    };
  }
  const row = await deps.chatState.open(chatId);
  if (!row) return { reason: 'unknown_chat' };
  if (archived && row.chatStatus?.state === 'running') {
    deps.hostLink.send(surfaceId, { type: 'chat.stop_request', chatId });
  }
  deps.hostLink.send(surfaceId, { type: 'chat.archive_request', chatId, archived });
  return null;
}

/**
 * Recoverable soft-delete: stops the chat, tells the host, and moves the chat to the Deleted section at once. The
 * record is untouched. Reserved special threads are part of the install's fixed structure and are never deleted.
 */
export async function deleteChat(
  deps: LifecycleDeps,
  surfaceId: string,
  chatId: string,
): Promise<Refusal | null> {
  if (isReservedSpecialThread(chatId)) {
    return {
      reason: 'reserved_special_thread',
      message: `cannot delete reserved special thread: ${chatId}`,
    };
  }
  if (!(await deps.chatState.open(chatId))) return { reason: 'unknown_chat' };
  deps.hostLink.send(surfaceId, { type: 'chat.stop_request', chatId });
  deps.hostLink.send(surfaceId, { type: 'chat.delete_request', chatId, deleted: true });
  await deps.chatState.setDeleted(chatId, true);
  deps.dropHeld(chatId);
  // One draft per chat, and deleting the chat drops it with its still-draft attachments (spec/14 § Composer).
  discardComposerDraftAttachments(deps, chatId, surfaceId);
  deps.composerDrafts.clear(chatId);
  return null;
}

export async function restoreChat(
  deps: LifecycleDeps,
  surfaceId: string,
  chatId: string,
): Promise<Refusal | null> {
  if (!(await deps.chatState.open(chatId))) return { reason: 'unknown_chat' };
  deps.hostLink.send(surfaceId, { type: 'chat.delete_request', chatId, deleted: false });
  await deps.chatState.setDeleted(chatId, false);
  return null;
}

/**
 * Hide or show (spec/04 § Hidden). Only an active chat can be hidden, and a reserved special thread never; showing
 * has no precondition. The host applies the change and reports it, which moves the chat between sections.
 */
export async function hideChat(
  deps: Pick<LifecycleDeps, 'hostLink' | 'chatState'>,
  surfaceId: string,
  chatId: string,
  hidden: boolean,
): Promise<Refusal | null> {
  const chat = await deps.chatState.open(chatId);
  if (!chat) return { reason: 'unknown_chat' };
  if (hidden && isReservedSpecialThread(chatId)) {
    return {
      reason: 'reserved_special_thread',
      message: `special threads cannot be hidden: ${chatId}`,
    };
  }
  if (hidden && chat.status !== 'active') {
    return {
      reason: 'not_applicable',
      message: `only an active chat can be hidden (this one is ${chat.status})`,
    };
  }
  deps.hostLink.send(surfaceId, { type: 'chat.hide_request', chatId, hidden });
  return null;
}
