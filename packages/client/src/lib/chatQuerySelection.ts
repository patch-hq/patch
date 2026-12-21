// What a lifecycle view has selected for a bulk action (spec/04 § Bulk
// actions): chats picked one by one, or every chat the query matches except
// those taken back out. The second is how "select all 1,700" works without
// holding 1,700 ids, and without acting on a chat that arrived after the count
// was shown (the target carries the count, and the server refuses a stale one).
import type { BulkTarget, ChatQuery } from '@patch/wire';

export type Selection =
  | { mode: 'ids'; ids: ReadonlySet<string> }
  | { mode: 'all'; except: ReadonlySet<string>; total: number };

export const NO_SELECTION: Selection = { mode: 'ids', ids: new Set() };

export function toggle(sel: Selection, chatId: string): Selection {
  if (sel.mode === 'all') {
    const except = new Set(sel.except);
    if (!except.delete(chatId)) except.add(chatId);
    return { ...sel, except };
  }
  const ids = new Set(sel.ids);
  if (!ids.delete(chatId)) ids.add(chatId);
  return { mode: 'ids', ids };
}

export function selectAll(total: number): Selection {
  return { mode: 'all', except: new Set(), total };
}

export function isSelected(sel: Selection, chatId: string): boolean {
  return sel.mode === 'all' ? !sel.except.has(chatId) : sel.ids.has(chatId);
}

export function selectedCount(sel: Selection): number {
  return sel.mode === 'all' ? sel.total - sel.except.size : sel.ids.size;
}

/** The query now matches `total` chats, and the user has seen it: keep the deselections that still apply. */
export function withTotal(sel: Selection, total: number): Selection {
  return sel.mode === 'all' ? { ...sel, total } : sel;
}

export function targetOf(sel: Selection, query: ChatQuery): BulkTarget {
  return sel.mode === 'all'
    ? { query, except: [...sel.except], expectedTotal: sel.total }
    : { ids: [...sel.ids] };
}
