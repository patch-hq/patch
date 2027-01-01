// Load and save the layout (`patch.layout.v4`). Unreadable data throws
// LayoutCorruptError: the caller reports it, nothing here starts fresh on its own.
import { violation } from '../model/invariants.js';
import { emptyLayout, newDraft } from '../model/workspace.js';
import {
  isRef,
  type Closed,
  type Group,
  type History,
  type Layout,
  type Node,
  type Pane,
  type Ref,
  type Selection,
  type Split,
  type Tab,
  type Workspace,
} from '../model/types.js';
import { arr, corrupt, num, readTree, rec, str } from './read.js';

export const LAYOUT_KEY = 'patch.layout.v4';

/** Pages the Inbox replaced (spec/14 § Inbox): a saved tab or Back entry of one is the Inbox now. */
const RETIRED_FOR_INBOX: readonly unknown[] = ['triage', 'waiting'];

function readRef(v: unknown, path: string): Ref {
  if (RETIRED_FOR_INBOX.includes((v as { kind?: unknown } | null)?.kind)) return { kind: 'inbox' };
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

function decodeSplit(v: unknown, path: string): Split<Pane> {
  const tree = readTree<Pane>(v, path, 'pane', (_, id) => ({ type: 'pane', id }));
  return tree.type === 'split' ? tree : corrupt(path, v, 'expected a split');
}

/** A layout saved before groups could be split has no `splits`. */
function decodeWorkspace(v: unknown, path: string): Workspace {
  const w = rec(v, path);
  return {
    id: str(w['id'], `${path}.id`),
    subject: readRef(w['subject'], `${path}.subject`),
    tabs: arr(w['tabs'], `${path}.tabs`).map((t, i) => decodeTab(t, `${path}.tabs[${i}]`)),
    activeId: str(w['activeId'], `${path}.activeId`),
    splits: arr(w['splits'] ?? [], `${path}.splits`).map((s, i) =>
      decodeSplit(s, `${path}.splits[${i}]`),
    ),
  };
}

const decodeNode = (v: unknown, path: string): Node =>
  readTree<Group>(v, path, 'group', (n, id, at) => ({
    type: 'group',
    id,
    workspaceId: str(n['workspaceId'], `${at}.workspaceId`),
  }));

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

function decodeClosed(v: unknown, path: string): Closed {
  const c = rec(v, path);
  return {
    subject: readRef(c['subject'], `${path}.subject`),
    tabs: arr(c['tabs'], `${path}.tabs`).map((t, i) => {
      const at = `${path}.tabs[${i}]`;
      const entry = rec(t, at);
      return {
        tab: decodeTab(entry['tab'], `${at}.tab`),
        index: num(entry['index'], `${at}.index`),
      };
    }),
    activeId: str(c['activeId'], `${path}.activeId`),
    splits: arr(c['splits'], `${path}.splits`).map((s, i) =>
      decodeSplit(s, `${path}.splits[${i}]`),
    ),
    ownGroup: c['ownGroup'] === true,
  };
}

/**
 * One workspace per subject: where two of those pages were each open, the first
 * is the Inbox and the others become new chats, in place and in Back.
 */
function oneInbox(layout: Layout): Layout {
  const [, ...extra] = Object.values(layout.workspaces).filter((w) => w.subject.kind === 'inbox');
  if (extra.length === 0) return layout;
  const drafts = new Map(extra.map((w) => [w.id, newDraft()]));
  const swap = (workspaceId: string, ref: Ref): Ref =>
    ref.kind === 'inbox' ? (drafts.get(workspaceId) ?? ref) : ref;
  return {
    ...layout,
    workspaces: Object.fromEntries(
      Object.values(layout.workspaces).map((w) => [
        w.id,
        {
          ...w,
          subject: swap(w.id, w.subject),
          tabs: w.tabs.map((t) => ({ ...t, ref: swap(w.id, t.ref) })),
        },
      ]),
    ),
    history: {
      ...layout.history,
      entries: layout.history.entries.map((e) => ({ ...e, ref: swap(e.workspaceId, e.ref) })),
    },
  };
}

export function decodeLayout(v: unknown): Layout {
  const l = rec(v, '$');
  if (l['v'] !== 4) corrupt('$.v', l['v'], 'expected version 4');
  const layout = oneInbox({
    root: decodeNode(l['root'], '$.root'),
    focusedGroupId: str(l['focusedGroupId'], '$.focusedGroupId'),
    workspaces: Object.fromEntries(
      arr(l['workspaces'], '$.workspaces').map((w, i) => {
        const workspace = decodeWorkspace(w, `$.workspaces[${i}]`);
        return [workspace.id, workspace];
      }),
    ),
    history: decodeHistory(l['history'], '$.history'),
    // A layout saved before closed tabs were kept has none.
    closed: arr(l['closed'] ?? [], '$.closed').map((c, i) => decodeClosed(c, `$.closed[${i}]`)),
  });
  const broken = violation(layout);
  return broken === undefined ? layout : corrupt('$', layout, broken);
}

export function encodeLayout(layout: Layout): string {
  return JSON.stringify({
    v: 4,
    root: layout.root,
    focusedGroupId: layout.focusedGroupId,
    workspaces: Object.values(layout.workspaces),
    history: layout.history,
    closed: layout.closed,
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return corrupt('$', text, 'not JSON');
  }
}

/** The saved layout, or one new-chat group when none is saved. */
export function loadLayout(storage: Storage): Layout {
  const saved = storage.getItem(LAYOUT_KEY);
  return saved === null ? emptyLayout() : decodeLayout(parse(saved));
}

export function saveLayout(storage: Storage, layout: Layout): void {
  storage.setItem(LAYOUT_KEY, encodeLayout(layout));
}
