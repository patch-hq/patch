// v2 -> v3. v2 was a row of groups, each a pane tree of tabs described by a
// `descriptor`, plus stashed per-chat layouts. Only each group's live tree carries
// over: stashed layouts are re-derivable from the sidebar.
import { newTab } from '../model/tab.js';
import { normalise } from '../model/tree.js';
import {
  fieldNames,
  isRef,
  kindOf,
  type Group,
  type Layout,
  type Node,
  type Ref,
} from '../model/types.js';
import { arr, corrupt, num, rec, str } from './read.js';

const TAB_KINDS_V2 = ['chat', 'terminal', 'browser', 'file'];
/** v2 `page` tabs by page name; the v3 kind when it is named differently. */
const PAGES_V2: Record<string, string> = {
  jobs: 'jobs',
  job: 'job',
  settings: 'settings',
  files: 'files',
  'host-files': 'hostFiles',
  pads: 'pads',
  triage: 'triage',
  inbox: 'inbox',
  waiting: 'waiting',
  pad: 'pad',
  'new-pad': 'newPad',
  artifact: 'artifact',
};

function toRef(descriptor: unknown, path: string): Ref {
  const d = rec(descriptor, path);
  const v2 = str(d['kind'], `${path}.kind`);
  const name = v2 === 'page' ? str(d['page'], `${path}.page`) : v2;
  const kind = kindOf(
    (v2 === 'page' ? PAGES_V2[name] : TAB_KINDS_V2.includes(v2) ? v2 : undefined) ?? '',
  );
  if (kind === null) return corrupt(path, descriptor, `unknown tab kind "${name}"`);
  // A v2 page tab's `page` names the page; it is not the v3 settings tab's own `page` field.
  const data = v2 === 'page' ? { ...d, page: undefined } : d;
  const fields = Object.fromEntries(
    fieldNames(kind).flatMap((f) => (data[f] === undefined ? [] : [[f, data[f]]])),
  );
  const ref = { kind, ...fields };
  return isRef(ref) ? ref : corrupt(path, descriptor, `not a valid ${kind} tab`);
}

function toNode(v: unknown, path: string): Node {
  const n = rec(v, path);
  const id = str(n['id'], `${path}.id`);
  if (n['type'] === 'leaf') {
    const olds = arr(n['tabs'], `${path}.tabs`).map((t, i) => {
      const tab = rec(t, `${path}.tabs[${i}]`);
      return {
        old: str(tab['id'], `${path}.tabs[${i}].id`),
        tab: newTab(toRef(tab['descriptor'], `${path}.tabs[${i}].descriptor`)),
      };
    });
    const active = olds.find((t) => t.old === n['activeTabId']) ?? olds[0];
    return { type: 'group', id, tabs: olds.map((t) => t.tab), activeId: active?.tab.id ?? null };
  }
  if (n['type'] === 'split') {
    const direction = n['direction'];
    if (direction !== 'row' && direction !== 'column')
      corrupt(`${path}.direction`, direction, 'expected row or column');
    const children = arr(n['children'], `${path}.children`).map((c, i) => {
      const child = rec(c, `${path}.children[${i}]`);
      return {
        node: toNode(child['pane'], `${path}.children[${i}].pane`),
        size: num(child['size'], `${path}.children[${i}].size`),
      };
    });
    return { type: 'split', id, dir: direction, children };
  }
  return corrupt(`${path}.type`, n['type'], 'expected leaf or split');
}

const firstGroup = (n: Node): Group => (n.type === 'group' ? n : firstGroup(n.children[0]!.node));

function findNode(n: Node, id: string): Node | undefined {
  if (n.id === id) return n;
  if (n.type === 'group') return undefined;
  for (const c of n.children) {
    const found = findNode(c.node, id);
    if (found) return found;
  }
  return undefined;
}

export function migrateV2(raw: unknown): Layout {
  const v2 = rec(raw, '$');
  const groups = arr(v2['groups'], '$.groups').map((g, i) => {
    const path = `$.groups[${i}]`;
    const group = rec(g, path);
    const root = toNode(group['root'], `${path}.root`);
    const focused = findNode(root, str(group['activePaneId'], `${path}.activePaneId`)) ?? root;
    return {
      id: str(group['id'], `${path}.id`),
      root,
      size: num(group['size'], `${path}.size`),
      focus: firstGroup(focused).id,
    };
  });
  if (groups.length === 0) corrupt('$.groups', groups, 'no groups');
  const focusedId = str(v2['focusedGroupId'], '$.focusedGroupId');
  const focused = groups.find((g) => g.id === focusedId);
  if (!focused) corrupt('$.focusedGroupId', focusedId, 'names no group');
  const root =
    groups.length === 1
      ? groups[0]!.root
      : normalise({
          type: 'split',
          id: crypto.randomUUID(),
          dir: 'row',
          children: groups.map((g) => ({ node: g.root, size: g.size })),
        });
  return { root: normalise(root), focusedGroupId: focused.focus };
}
