// What a lifecycle screen has selected for a bulk action (spec/04 § Bulk
// actions). `all` false: `marked` are the chats picked one by one. `all` true:
// every chat the query matches, less the `marked` ones taken back out. That is
// how "select all 10,000" works without holding 10,000 ids.
import type { BulkTarget, ChatQuery } from '@patch/wire';

export interface Selection {
  all: boolean;
  marked: ReadonlySet<string>;
}

export const NO_SELECTION: Selection = { all: false, marked: new Set() };
export const SELECT_ALL: Selection = { all: true, marked: new Set() };

export function toggle(sel: Selection, chatId: string): Selection {
  const marked = new Set(sel.marked);
  if (!marked.delete(chatId)) marked.add(chatId);
  return { all: sel.all, marked };
}

export function isSelected(sel: Selection, chatId: string): boolean {
  return sel.marked.has(chatId) !== sel.all;
}

/** How many chats are selected, `total` being how many the query matches. */
export function selectedCount(sel: Selection, total: number): number {
  return sel.all ? total - sel.marked.size : sel.marked.size;
}

/** The target a bulk call acts on; `total` is the count the user was shown. */
export function targetOf(sel: Selection, query: ChatQuery, total: number): BulkTarget {
  return sel.all
    ? { query, except: [...sel.marked], expectedTotal: total }
    : { ids: [...sel.marked] };
}
