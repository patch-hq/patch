// Layouts written before workspaces (v3, v2) are read into one LegacyLayout, then
// `fromLegacy` turns it into a workspace layout (docs/plans/tabs-workspaces.md §8).
import { withHistory } from '../model/history.js';
import { newTab, newWorkspace, refKey } from '../model/tab.js';
import { normalise, removeGroup } from '../model/tree.js';
import { isRef, type Layout, type Node, type Tab, type Workspace } from '../model/types.js';
import { homeOf, newDraft } from '../model/workspace.js';
import { arr, corrupt, num, rec, str } from './read.js';

export interface LegacyGroup {
  type: 'group';
  id: string;
  tabs: Tab[];
  activeId: string | null;
}
export interface LegacySplit {
  type: 'split';
  id: string;
  dir: 'row' | 'column';
  children: { node: LegacyNode; size: number }[];
}
export type LegacyNode = LegacyGroup | LegacySplit;
export interface LegacyLayout {
  root: LegacyNode;
  focusedGroupId: string;
}

function readTab(v: unknown, path: string): Tab {
  const t = rec(v, path);
  const entries = arr(t['entries'], `${path}.entries`);
  const at = num(t['at'], `${path}.at`);
  const ref = entries[at];
  if (!Number.isInteger(at) || !isRef(ref)) corrupt(`${path}.at`, at, 'names no valid ref');
  return {
    id: str(t['id'], `${path}.id`),
    ref,
    ...(t['pendingSeq'] !== undefined
      ? { pendingSeq: num(t['pendingSeq'], `${path}.pendingSeq`) }
      : {}),
  };
}

function readNode(v: unknown, path: string): LegacyNode {
  const n = rec(v, path);
  const id = str(n['id'], `${path}.id`);
  if (n['type'] === 'group') {
    return {
      type: 'group',
      id,
      tabs: arr(n['tabs'], `${path}.tabs`).map((t, i) => readTab(t, `${path}.tabs[${i}]`)),
      activeId: n['activeId'] === null ? null : str(n['activeId'], `${path}.activeId`),
    };
  }
  if (n['type'] === 'split') {
    const dir = n['dir'];
    if (dir !== 'row' && dir !== 'column') corrupt(`${path}.dir`, dir, 'expected row or column');
    const children = arr(n['children'], `${path}.children`).map((c, i) => {
      const child = rec(c, `${path}.children[${i}]`);
      return {
        node: readNode(child['node'], `${path}.children[${i}].node`),
        size: num(child['size'], `${path}.children[${i}].size`),
      };
    });
    return { type: 'split', id, dir, children };
  }
  return corrupt(`${path}.type`, n['type'], 'expected group or split');
}

export function readV3(raw: unknown): LegacyLayout {
  const l = rec(raw, '$');
  if (l['v'] !== 3) corrupt('$.v', l['v'], 'expected version 3');
  return {
    root: readNode(l['root'], '$.root'),
    focusedGroupId: str(l['focusedGroupId'], '$.focusedGroupId'),
  };
}

const groupsOf = (n: LegacyNode): LegacyGroup[] =>
  n.type === 'group' ? [n] : n.children.flatMap((c) => groupsOf(c.node));

/**
 * Each group becomes a workspace. Its subject is the home of its active tab, else of the
 * next tab whose home is free; a group with none free (two groups on one chat) merges into
 * the workspace that owns it and goes. Tab ids are kept; per-tab Back entries are not.
 */
export function fromLegacy(legacy: LegacyLayout): Layout {
  const workspaces: Record<string, Workspace> = {};
  const workspaceOf = new Map<string, string>();
  const owners = new Map<string, { workspaceId: string; groupId: string }>();
  const merged: string[] = [];

  for (const g of groupsOf(legacy.root)) {
    const active = g.tabs.find((t) => t.id === g.activeId) ?? g.tabs[0];
    const ordered = active ? [active, ...g.tabs.filter((t) => t !== active)] : [];
    const subject = ordered.map((t) => homeOf(t.ref)).find((h) => !owners.has(refKey(h)));
    if (active && !subject) {
      const owner = owners.get(refKey(homeOf(active.ref)))!;
      const into = workspaces[owner.workspaceId]!;
      const extra = g.tabs.filter((t) => !into.tabs.some((o) => refKey(o.ref) === refKey(t.ref)));
      workspaces[into.id] = { ...into, tabs: [...into.tabs, ...extra] };
      workspaceOf.set(g.id, into.id);
      merged.push(g.id);
      console.info(`Layout migration: group ${g.id} merged into group ${owner.groupId}`);
      continue;
    }
    const own = subject && g.tabs.find((t) => refKey(t.ref) === refKey(subject));
    const workspace =
      active && subject
        ? {
            ...newWorkspace(subject, own ?? newTab(subject)),
            tabs: [own ?? newTab(subject), ...g.tabs.filter((t) => t !== own)],
            activeId: active.id,
          }
        : newWorkspace(newDraft());
    workspaces[workspace.id] = workspace;
    workspaceOf.set(g.id, workspace.id);
    owners.set(refKey(workspace.subject), { workspaceId: workspace.id, groupId: g.id });
  }

  const groups = (n: LegacyNode): Node =>
    n.type === 'group'
      ? { type: 'group', id: n.id, workspaceId: workspaceOf.get(n.id)! }
      : { ...n, children: n.children.map((c) => ({ node: groups(c.node), size: c.size })) };
  const root = merged.reduce<Node | null>((r, id) => r && removeGroup(r, id), groups(legacy.root));
  const focused = merged.includes(legacy.focusedGroupId)
    ? [...owners.values()].find((o) => o.workspaceId === workspaceOf.get(legacy.focusedGroupId))!
        .groupId
    : legacy.focusedGroupId;
  return withHistory({ root: normalise(root!), focusedGroupId: focused, workspaces });
}
