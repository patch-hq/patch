// Bulk lifecycle actions (spec/04 § Bulk actions): one action over many chats,
// named by id or as every chat a query selects. Each chat goes through the
// same `chat-lifecycle` action the single-chat routes use, so a chat is
// skipped here for exactly the reasons it is refused there.
import type {
  BulkAction,
  BulkRequest,
  BulkResponse,
  BulkSkipReason,
  BulkTarget,
  BulkTotalMismatch,
} from '@patch/wire';
import type { ChatSummary } from './chat-registry.js';
import {
  archiveChat,
  deleteChat,
  hideChat,
  restoreChat,
  type LifecycleDeps,
  type Refusal,
} from './chat-lifecycle.js';
import { resolveQuery, type QueryDeps } from './chat-query-run.js';

export type BulkDeps = LifecycleDeps & QueryDeps;

export type BulkOutcome =
  | { status: 200; body: BulkResponse }
  | { status: 409; body: BulkTotalMismatch };

/** Whether the action has anything to do for a chat in its current state. */
function appliesTo(action: BulkAction, c: ChatSummary): boolean {
  switch (action) {
    case 'archive':
      return c.status !== 'archived' && c.status !== 'deleted';
    case 'unarchive':
      return c.status === 'archived';
    case 'delete':
      return c.status !== 'deleted';
    case 'restore':
      return c.status === 'deleted';
    case 'hide':
      return c.status === 'active' && !c.hidden;
    case 'show':
      return c.hidden;
  }
}

function act(
  deps: LifecycleDeps,
  action: BulkAction,
  surfaceId: string,
  chatId: string,
): Refusal | null {
  switch (action) {
    case 'archive':
      return archiveChat(deps, surfaceId, chatId, true);
    case 'unarchive':
      return archiveChat(deps, surfaceId, chatId, false);
    case 'delete':
      return deleteChat(deps, surfaceId, chatId);
    case 'restore':
      return restoreChat(deps, surfaceId, chatId);
    case 'hide':
      return hideChat(deps, surfaceId, chatId, true);
    case 'show':
      return hideChat(deps, surfaceId, chatId, false);
  }
}

/**
 * The chats a target names. A query target acts only if it still selects the
 * number of chats the user was shown (`expectedTotal`, counted before `except`
 * is taken out), so a chat that moved into the section meanwhile is never acted
 * on unseen.
 */
export async function resolveTarget(
  deps: QueryDeps,
  target: BulkTarget,
): Promise<{ ids: string[] } | { mismatch: BulkTotalMismatch }> {
  if ('ids' in target) return { ids: [...new Set(target.ids)] };
  const { rows } = await resolveQuery(deps, target.query);
  if (rows.length !== target.expectedTotal) {
    return { mismatch: { error: 'total_changed', total: rows.length } };
  }
  const except = new Set(target.except);
  return { ids: rows.map((c) => c.chatId).filter((id) => !except.has(id)) };
}

export async function runBulk(
  deps: BulkDeps,
  surfaceId: string,
  request: BulkRequest,
): Promise<BulkOutcome> {
  const { action, target } = request;
  const resolved = await resolveTarget(deps, target);
  if ('mismatch' in resolved) return { status: 409, body: resolved.mismatch };
  const { ids } = resolved;
  let done = 0;
  const skipped: BulkResponse['skipped'] = [];
  const skip = (chatId: string, reason: BulkSkipReason): void => {
    skipped.push({ chatId, reason });
  };
  for (const chatId of ids) {
    const row = deps.chatRegistry.get(chatId);
    if (row === undefined) {
      skip(chatId, 'unknown_chat');
    } else if (!appliesTo(action, row)) {
      skip(chatId, 'not_applicable');
    } else {
      const refusal = act(deps, action, surfaceId, chatId);
      if (refusal === null) done += 1;
      else skip(chatId, refusal.reason);
    }
  }
  return { status: 200, body: { done, skipped } };
}
