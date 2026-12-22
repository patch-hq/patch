// Every bulk call the phone makes (spec/04 § Bulk actions): the selection's
// bar and a project's Archive all both come here. A target that is a query is
// confirmed with the count the user is about to act on; if chats moved since
// the count was taken the server refuses with the new one and the user is asked
// again before anything happens.
import {
  BULK_ACTION_LABELS,
  count,
  errorCopy,
  folderName,
  type BulkAction,
  type BulkTarget,
  type ChatQuery,
  CHAT_QUERY_MAX_LIMIT,
  goalSetOpen,
} from '@patch/wire';
import { api, ApiError } from '../api/rest';
import { submitChange, useChatStore } from '@patch/client';
import type { Project } from '../stores/rosterIndex';
import { useUiStore } from '../stores/uiStore';
import { confirm } from './dialogs';

/** How many chats the target would act on that have an open goal. */
async function openGoalChats(target: BulkTarget): Promise<number> {
  if ('ids' in target) {
    const chats = useChatStore.getState().chats;
    return target.ids.filter((id) => goalSetOpen(chats[id]?.goalSet ?? null)).length;
  }
  const except = new Set(target.except ?? []);
  let n = 0;
  let cursor: string | undefined;
  do {
    const page = await api.queryChats({
      query: target.query,
      limit: CHAT_QUERY_MAX_LIMIT,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    for (const c of page.chats) {
      if (!except.has(c.chatId) && goalSetOpen(c.goalSet ?? null)) n += 1;
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return n;
}

/** Archiving stops a chat's open goal and its watches; one confirm names how many. */
function goalWarning(n: number): string {
  return `${count(n, 'chat')} with an open goal. Archiving stops the goal and its watches.`;
}

/** A selection of chats the phone holds is a change per chat, so it is made offline too. */
async function changeEach(action: BulkAction, ids: readonly string[]): Promise<void> {
  const each = (chatId: string): Promise<string> => {
    switch (action) {
      case 'archive':
      case 'unarchive':
        return submitChange('chat.archive', { chatId, archived: action === 'archive' });
      case 'delete':
      case 'restore':
        return submitChange('chat.delete', { chatId, deleted: action === 'delete' });
      case 'hide':
      case 'show':
        return submitChange('chat.hide', { chatId, hidden: action === 'hide' });
    }
  };
  await Promise.all(ids.map(each));
}

/** Run `action` on `target`; true when it was done. `where` finishes the question ("in forage"). */
export async function bulkChats(
  action: BulkAction,
  target: BulkTarget,
  where = '',
): Promise<boolean> {
  const ui = useUiStore.getState();
  const label = BULK_ACTION_LABELS[action];
  let t = target;
  let changed = false;
  for (;;) {
    let warning: string | undefined;
    if (action === 'archive') {
      try {
        const n = await openGoalChats(t);
        if (n > 0) warning = goalWarning(n);
      } catch (e) {
        ui.pushError(errorCopy.failed(action), { detail: e as Error });
        return false;
      }
    }
    if ('query' in t) {
      const question = `${label} ${count(t.expectedTotal - (t.except ?? []).length, 'chat')}${where}?`;
      if (!(await confirm(changed ? `The list changed. ${question}` : question, label, warning))) {
        return false;
      }
    } else if (warning !== undefined) {
      if (!(await confirm(`${label} ${count(t.ids.length, 'chat')}?`, label, warning)))
        return false;
    }
    if ('ids' in t) {
      try {
        await changeEach(action, t.ids);
        ui.pushOk(`${label}: ${count(t.ids.length, 'chat')}`);
        return true;
      } catch (e) {
        ui.pushError(errorCopy.failed(action), { detail: e as Error });
        return false;
      }
    }
    try {
      const res = await api.bulkChats({ action, target: t });
      if (res.skipped.length > 0) {
        ui.pushError(errorCopy.failed(action), {
          detail: `${res.skipped.length} of ${res.done + res.skipped.length} chats skipped`,
        });
      } else ui.pushOk(`${label}: ${count(res.done, 'chat')}`);
      return true;
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { total?: number } | null) : null;
      if (
        e instanceof ApiError &&
        e.status === 409 &&
        typeof body?.total === 'number' &&
        'query' in t
      ) {
        t = { ...t, expectedTotal: body.total };
        changed = true;
        continue;
      }
      ui.pushError(errorCopy.failed(action), { detail: e as Error });
      return false;
    }
  }
}

/** Archive every chat a project's card holds, pinned ones included. */
export async function archiveAllInProject({ folder, hostId }: Project): Promise<boolean> {
  const query: ChatQuery = {
    section: 'active',
    filters: { folders: [folder], hostIds: [hostId] },
  };
  const { total } = await api.queryChats({ query, limit: 0 });
  if (total === 0) return false;
  return bulkChats(
    'archive',
    { query, except: [], expectedTotal: total },
    ` in ${folderName(folder)}`,
  );
}
