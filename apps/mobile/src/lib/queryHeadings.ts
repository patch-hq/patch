// A lifecycle screen's rows under a heading wherever the group of the sort in
// force changes (the groups are the wire table's).
import { groupKey, groupLabel, type ChatSortKey } from '@patch/wire';
import type { QueryRow } from './useChatQuery';

export type QueryItem = { head: string; label: string } | { row: QueryRow };

export function withHeadings(rows: readonly QueryRow[], by: ChatSortKey, now: number): QueryItem[] {
  const items: QueryItem[] = [];
  let last: string | null | undefined;
  for (const r of rows) {
    const key = groupKey({ ...r.chat, ...r }, by, now);
    if (key !== '' && key !== last) {
      items.push({ head: `${by}:${key ?? ''}`, label: groupLabel(key, by, now) });
    }
    last = key;
    items.push({ row: r });
  }
  return items;
}
