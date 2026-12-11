// Settings → Memories: how the account's Claude Code memories are named and
// grouped on the phone (design/settings-redesign). Searching, filtering and
// paging are the server's; this is only how a page of them reads.

import { ACCOUNT_MEMORY_SCOPE, type MemorySummary } from '@patch/wire';

/** The type chips, in the design's order. `all` shows every type. */
export const MEMORY_TYPES = ['all', 'user', 'feedback', 'project', 'reference'] as const;
export type MemoryTypeFilter = (typeof MEMORY_TYPES)[number];

/** A memory's project as a person reads it: the repository or folder, or "About you" for the account's own. */
export function scopeLabel(scope: string): string {
  return scope === ACCOUNT_MEMORY_SCOPE ? 'About you' : (scope.split('/').at(-1) ?? scope);
}

/** What a memory is called: its frontmatter name, else its file name. */
export function memoryTitle(m: Pick<MemorySummary, 'name' | 'file'>): string {
  return m.name.trim() !== '' ? m.name : m.file;
}

interface MemoryGroup {
  scope: string;
  label: string;
  entries: MemorySummary[];
}

/** A page of memories grouped by project, in the order the server sent them. */
export function groupByScope(entries: readonly MemorySummary[]): MemoryGroup[] {
  const groups = new Map<string, MemorySummary[]>();
  for (const m of entries) groups.set(m.scope, [...(groups.get(m.scope) ?? []), m]);
  return [...groups].map(([scope, list]) => ({ scope, label: scopeLabel(scope), entries: list }));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `feedback · portfolio · 13 Sep` — a memory's detail line; the year is added when it is not this year's. */
export function memoryMeta(m: MemorySummary, now: number = Date.now()): string {
  const d = new Date(m.updatedAt);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}${sameYear ? '' : ` ${d.getFullYear()}`}`;
  return [m.memoryType || 'unknown', scopeLabel(m.scope), day].join(' · ');
}
