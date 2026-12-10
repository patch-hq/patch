// Load and save the layout (`patch.layout.v3`). Unreadable data throws
// LayoutCorruptError: the caller reports it, nothing here starts fresh on its own.
import { forStorage } from '../model/tab.js';
import { emptyLayout, mapGroups } from '../model/tree.js';
import { isRef, type Group, type Layout, type Node, type Tab } from '../model/types.js';
import { migrateV2 } from './migrate.js';
import { arr, corrupt, num, rec, str } from './read.js';

export const LAYOUT_KEY = 'patch.layout.v3';
export const LAYOUT_KEY_V2 = 'patch.layout.v2';

function decodeTab(v: unknown, path: string): Tab {
  const t = rec(v, path);
  const entries = arr(t['entries'], `${path}.entries`).map((e, i) =>
    isRef(e) ? e : corrupt(`${path}.entries[${i}]`, e, 'not a valid ref'),
  );
  const at = num(t['at'], `${path}.at`);
  if (!Number.isInteger(at) || at < 0 || at >= entries.length) {
    corrupt(`${path}.at`, at, 'outside the tab history');
  }
  return {
    id: str(t['id'], `${path}.id`),
    entries,
    at,
    ...(t['pendingSeq'] !== undefined
      ? { pendingSeq: num(t['pendingSeq'], `${path}.pendingSeq`) }
      : {}),
  };
}

function decodeNode(v: unknown, path: string): Node {
  const n = rec(v, path);
  const id = str(n['id'], `${path}.id`);
  if (n['type'] === 'group') {
    const tabs = arr(n['tabs'], `${path}.tabs`).map((t, i) => decodeTab(t, `${path}.tabs[${i}]`));
    const activeId = n['activeId'] === null ? null : str(n['activeId'], `${path}.activeId`);
    if (
      (activeId === null) !== (tabs.length === 0) ||
      (activeId !== null && !tabs.some((t) => t.id === activeId))
    ) {
      corrupt(`${path}.activeId`, activeId, "does not name one of the group's tabs");
    }
    return { type: 'group', id, tabs, activeId };
  }
  if (n['type'] === 'split') {
    const dir = n['dir'];
    if (dir !== 'row' && dir !== 'column') corrupt(`${path}.dir`, dir, 'expected row or column');
    const children = arr(n['children'], `${path}.children`).map((c, i) => {
      const child = rec(c, `${path}.children[${i}]`);
      return {
        node: decodeNode(child['node'], `${path}.children[${i}].node`),
        size: num(child['size'], `${path}.children[${i}].size`),
      };
    });
    if (children.length < 2) corrupt(`${path}.children`, children, 'a split needs two children');
    return { type: 'split', id, dir, children };
  }
  return corrupt(`${path}.type`, n['type'], 'expected group or split');
}

export function decodeLayout(v: unknown): Layout {
  const l = rec(v, '$');
  if (l['v'] !== 3) corrupt('$.v', l['v'], 'expected version 3');
  const root = decodeNode(l['root'], '$.root');
  const focusedGroupId = str(l['focusedGroupId'], '$.focusedGroupId');
  const groups: Group[] = [];
  mapGroups(root, (g) => (groups.push(g), g));
  if (!groups.some((g) => g.id === focusedGroupId)) {
    corrupt('$.focusedGroupId', focusedGroupId, 'names no group');
  }
  return { root, focusedGroupId };
}

export function encodeLayout(layout: Layout): string {
  const root = mapGroups(layout.root, (g) => ({ ...g, tabs: g.tabs.map(forStorage) }));
  return JSON.stringify({ v: 3, root, focusedGroupId: layout.focusedGroupId });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return corrupt('$', text, 'not JSON');
  }
}

/** The v3 layout; else the v2 one migrated (v2 is left in place); else one empty group. */
export function loadLayout(storage: Storage): Layout {
  const v3 = storage.getItem(LAYOUT_KEY);
  if (v3 !== null) return decodeLayout(parse(v3));
  const v2 = storage.getItem(LAYOUT_KEY_V2);
  return v2 !== null ? migrateV2(parse(v2)) : emptyLayout();
}

export function saveLayout(storage: Storage, layout: Layout): void {
  storage.setItem(LAYOUT_KEY, encodeLayout(layout));
}
