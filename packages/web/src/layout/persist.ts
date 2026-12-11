// Load and save the layout (`patch.layout.v4`). Unreadable data throws
// LayoutCorruptError: the caller reports it, nothing here starts fresh on its own.
import { violation } from '../model/invariants.js';
import { emptyLayout } from '../model/workspace.js';
import {
  isRef,
  type History,
  type Layout,
  type Node,
  type Ref,
  type Selection,
  type Tab,
  type Workspace,
} from '../model/types.js';
import { fromLegacy, readV3 } from './legacy.js';
import { readV2 } from './migrate.js';
import { arr, corrupt, num, rec, str } from './read.js';

export const LAYOUT_KEY = 'patch.layout.v4';
export const LAYOUT_KEY_V3 = 'patch.layout.v3';
export const LAYOUT_KEY_V2 = 'patch.layout.v2';

function readRef(v: unknown, path: string): Ref {
  return isRef(v) ? v : corrupt(path, v, 'not a valid ref');
}

function decodeTab(v: unknown, path: string): Tab {
  const t = rec(v, path);
  return {
    id: str(t['id'], `${path}.id`),
    ref: readRef(t['ref'], `${path}.ref`),
    ...(t['pendingSeq'] !== undefined
      ? { pendingSeq: num(t['pendingSeq'], `${path}.pendingSeq`) }
      : {}),
  };
}

function decodeWorkspace(v: unknown, path: string): Workspace {
  const w = rec(v, path);
  return {
    id: str(w['id'], `${path}.id`),
    subject: readRef(w['subject'], `${path}.subject`),
    tabs: arr(w['tabs'], `${path}.tabs`).map((t, i) => decodeTab(t, `${path}.tabs[${i}]`)),
    activeId: str(w['activeId'], `${path}.activeId`),
  };
}

function decodeNode(v: unknown, path: string): Node {
  const n = rec(v, path);
  const id = str(n['id'], `${path}.id`);
  if (n['type'] === 'group') {
    return { type: 'group', id, workspaceId: str(n['workspaceId'], `${path}.workspaceId`) };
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

function decodeHistory(v: unknown, path: string): History {
  const h = rec(v, path);
  return {
    at: num(h['at'], `${path}.at`),
    entries: arr(h['entries'], `${path}.entries`).map((e, i): Selection => {
      const entry = rec(e, `${path}.entries[${i}]`);
      return {
        groupId: str(entry['groupId'], `${path}.entries[${i}].groupId`),
        workspaceId: str(entry['workspaceId'], `${path}.entries[${i}].workspaceId`),
        tabId: str(entry['tabId'], `${path}.entries[${i}].tabId`),
        ref: readRef(entry['ref'], `${path}.entries[${i}].ref`),
      };
    }),
  };
}

export function decodeLayout(v: unknown): Layout {
  const l = rec(v, '$');
  if (l['v'] !== 4) corrupt('$.v', l['v'], 'expected version 4');
  const layout: Layout = {
    root: decodeNode(l['root'], '$.root'),
    focusedGroupId: str(l['focusedGroupId'], '$.focusedGroupId'),
    workspaces: Object.fromEntries(
      arr(l['workspaces'], '$.workspaces').map((w, i) => {
        const workspace = decodeWorkspace(w, `$.workspaces[${i}]`);
        return [workspace.id, workspace];
      }),
    ),
    history: decodeHistory(l['history'], '$.history'),
  };
  const broken = violation(layout);
  return broken === undefined ? layout : corrupt('$', layout, broken);
}

const storedTab = ({ id, ref, pendingSeq }: Tab): Tab => ({
  id,
  ref,
  ...(pendingSeq !== undefined ? { pendingSeq } : {}),
});

export function encodeLayout(layout: Layout): string {
  return JSON.stringify({
    v: 4,
    root: layout.root,
    focusedGroupId: layout.focusedGroupId,
    workspaces: Object.values(layout.workspaces).map((w) => ({
      ...w,
      tabs: w.tabs.map(storedTab),
    })),
    history: layout.history,
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return corrupt('$', text, 'not JSON');
  }
}

/** The v4 layout; else the v3 or v2 one converted (left in place); else one new-chat group. */
export function loadLayout(storage: Storage): Layout {
  const v4 = storage.getItem(LAYOUT_KEY);
  if (v4 !== null) return decodeLayout(parse(v4));
  const v3 = storage.getItem(LAYOUT_KEY_V3);
  if (v3 !== null) return fromLegacy(readV3(parse(v3)));
  const v2 = storage.getItem(LAYOUT_KEY_V2);
  return v2 !== null ? fromLegacy(readV2(parse(v2))) : emptyLayout();
}

export function saveLayout(storage: Storage, layout: Layout): void {
  storage.setItem(LAYOUT_KEY, encodeLayout(layout));
}
