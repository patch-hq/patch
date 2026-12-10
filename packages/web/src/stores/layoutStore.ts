// layoutStore — the layout of the main area (spec/14 § Layout, § Groups,
// panes and tabs). Three levels: an ordered row of GROUPS, each showing one
// chat and holding its own tree of PANES, each pane holding an ordered list of
// TABS. Persisted per-user across reloads and restarts, the same
// `localStorage` convention as the rest of `## Layout`.
//
// The focused group's tree is mirrored at the top level as `root` and
// `activePaneId`, and every pane/tab action operates on it — so an action that
// names a pane in another group first focuses that group.
//
// A tab's identity is its descriptor's key (`tabKey` below): opening a
// descriptor that is already open anywhere in the focused group's tree focuses
// that tab instead of duplicating it (spec/14 § Opening things).

import { create } from 'zustand';

/** A page tab's own kind — spec/14 § Panes and tabs: "pages (Jobs, a job's
 *  editor, Settings)", and an artifact the chat published (spec/14 § Artifacts). */
export type PageKind =
  | 'jobs'
  | 'job'
  | 'job-runs'
  | 'job-prompt'
  | 'sequence'
  | 'settings'
  | 'files'
  | 'host-files'
  | 'pads'
  | 'triage'
  | 'inbox'
  | 'pad'
  | 'new-pad'
  | 'artifact';

export type TabDescriptor =
  | { kind: 'chat'; chatId: string }
  | { kind: 'terminal'; chatId: string }
  /** The chat's agent browser, large, beside the chat (spec/14 § Browser). */
  | { kind: 'browser'; chatId: string }
  | { kind: 'file'; chatId: string; path: string }
  | { kind: 'page'; page: 'jobs' }
  | { kind: 'page'; page: 'job'; jobId: string }
  /** A job's runs — one tab per job. */
  | { kind: 'page'; page: 'job-runs'; jobId: string }
  /** A job's prompt, full height; edits the editor tab's draft. */
  | { kind: 'page'; page: 'job-prompt'; jobId: string }
  /** A chain of `follows` jobs, keyed by its first job. */
  | { kind: 'page'; page: 'sequence'; headId: string }
  | { kind: 'page'; page: 'settings' }
  | { kind: 'page'; page: 'files'; chatId: string }
  /** A host's filesystem by absolute path, no chat (spec/14 § File browser). Singleton. */
  | { kind: 'page'; page: 'host-files' }
  | { kind: 'page'; page: 'pads' }
  | { kind: 'page'; page: 'triage' }
  | { kind: 'page'; page: 'inbox' }
  | { kind: 'page'; page: 'pad'; padId: string }
  | { kind: 'page'; page: 'new-pad'; chatId?: string }
  /** A page the chat published with `patch_artifact` (spec/14 § Artifacts). `url` is the signed, server-served URL. */
  | { kind: 'page'; page: 'artifact'; chatId: string; artifactId: string; url: string };

export interface Tab {
  /** Stable identity — `tabKey(descriptor)`. Also the React key. */
  id: string;
  descriptor: TabDescriptor;
  /**
   * A one-shot jump target for a chat tab opened from a search result
   * (`?seq=` — spec/14 § Main chat panel). Consumed and cleared by the tab's
   * own content the moment it reads it; re-opening the same chat at a new
   * `seq` overwrites it even if the tab was already open.
   */
  pendingSeq?: number;
}

export interface LeafPane {
  type: 'leaf';
  id: string;
  tabs: Tab[];
  /** Null only when `tabs` is empty. */
  activeTabId: string | null;
}

export interface SplitPane {
  type: 'split';
  id: string;
  direction: 'row' | 'column';
  /** `size` is this child's fraction of the split (all children sum to 1). */
  children: { pane: PaneNode; size: number }[];
}

export type PaneNode = LeafPane | SplitPane;

/** A pane tree and which of its panes has focus. */
export interface GroupLayout {
  root: PaneNode;
  activePaneId: string;
  /** Where the user last put a terminal ('bottom' class) or a files/browser/
   *  editor tab ('side' class): that pane, while it still exists, is where
   *  the next such tab opens (spec/14 § Opening things). */
  toolHomes?: Partial<Record<ToolClass, string>>;
}

/** One chat's workspace (spec/14 § Groups). */
export interface Group extends GroupLayout {
  id: string;
  /** The chat this group is showing; null for a group that has none yet. */
  chatId: string | null;
  /** Layouts of the chats this group has shown before, by chat id, so
   *  switching back restores panes and tabs as they were left. */
  layouts: Record<string, GroupLayout>;
  /** This group's fraction of the row width (all groups sum to 1). */
  size: number;
  /** When the group was last focused (monotonic stamp, not a clock reading), so
   *  a chat showing in several groups focuses the most recently used one. */
  usedAt?: number;
}

/** Which edge of a pane a tab was dropped on (spec/14 § Panes and tabs). */
export type SplitEdge = 'left' | 'right' | 'top' | 'bottom';

export interface OpenTabOptions {
  /** Target pane — defaults to the active pane. Must name a leaf pane. */
  paneId?: string;
  /**
   * `'active'` (default) replaces the target pane's active tab — unless it is
   * dirty, in which case it falls back to `'tab'` (spec/14 § Opening things).
   * `'tab'` always adds a new tab. `'split'` opens a new pane at `edge`.
   */
  placement?: 'active' | 'tab' | 'split';
  /**
   * Back/forward navigation: never add a tab. A clean active tab is replaced as
   * usual; a dirty one is left alone and `openTab` returns false so the caller
   * can say why nothing opened.
   */
  replaceOnly?: boolean;
  edge?: SplitEdge;
  seq?: number;
}

/** Pages a window shows at most once, whichever group holds them (spec/14 § Triage). */
const ONE_PER_WINDOW: ReadonlySet<PageKind> = new Set(['triage']);

const LAYOUT_KEY = 'patch.layout.v2';
/** The single-tree layout this replaced; read once and migrated into one group. */
const LEGACY_LAYOUT_KEY = 'patch.layout.v1';
/** How many distinct group colours there are (`.g1`…`.g5` in index.css). */
export const GROUP_COLOURS = 5;
/** A group never shrinks below this many pixels (spec/14 § Groups). */
export const MIN_GROUP_WIDTH_PX = 420;
/** A split child never shrinks below this fraction of its split (spec/14 §
 *  Panes and tabs — "Dividers are drag-resizable"): a divider that could drag
 *  a pane to zero width could drag it out of existence without the explicit
 *  close gesture the spec describes. */
export const MIN_PANE_FRACTION = 0.12;

function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Terminal, Files, Browser and Editor are ordinary tabs; the class only says
 *  where one opens when nothing else decides (spec/14 § Opening things). */
export type ToolClass = 'bottom' | 'side';

/** Share of the group a freshly opened tool pane takes. */
export const TOOL_PANE_FRACTION: Record<ToolClass, number> = { bottom: 0.3, side: 0.36 };

export function toolClass(descriptor: TabDescriptor): ToolClass | null {
  if (descriptor.kind === 'terminal') return 'bottom';
  if (descriptor.kind === 'browser') return 'side';
  if (descriptor.kind === 'page' && descriptor.page === 'files') return 'side';
  return null;
}

export function tabKey(descriptor: TabDescriptor): string {
  switch (descriptor.kind) {
    case 'chat':
      return `chat:${descriptor.chatId}`;
    case 'terminal':
      return `terminal:${descriptor.chatId}`;
    case 'browser':
      return `browser:${descriptor.chatId}`;
    case 'file':
      return `file:${descriptor.chatId}:${descriptor.path}`;
    case 'page':
      switch (descriptor.page) {
        case 'job':
        case 'job-runs':
        case 'job-prompt':
          return `page:${descriptor.page}:${descriptor.jobId}`;
        case 'sequence':
          return `page:sequence:${descriptor.headId}`;
        case 'files':
          return `page:files:${descriptor.chatId}`;
        case 'pad':
          return `page:pad:${descriptor.padId}`;
        case 'artifact':
          return `page:artifact:${descriptor.chatId}:${descriptor.artifactId}`;
        default:
          return `page:${descriptor.page}`;
      }
  }
}

/**
 * A tab reports its own dirtiness here — a file tab's unsaved draft lives in
 * the `FileEditorTab` component itself (in-memory only, same convention as
 * the old rail's draft), not in this store, so it calls
 * `setTabDirty` on every keystroke/save rather than this store deriving it.
 * Every other kind is never dirty.
 */
const dirtyTabIds = new Set<string>();

export function isTabDirty(tab: Tab): boolean {
  return dirtyTabIds.has(tab.id);
}

export function setTabDirty(tabId: string, dirty: boolean): void {
  if (dirty) dirtyTabIds.add(tabId);
  else dirtyTabIds.delete(tabId);
}

function makeLeaf(tabs: Tab[] = [], activeTabId: string | null = null): LeafPane {
  return { type: 'leaf', id: genId('pane'), tabs, activeTabId };
}

function defaultRoot(): LeafPane {
  return makeLeaf();
}

interface Found {
  pane: LeafPane;
  tab: Tab;
  index: number;
}

/** Depth-first search for a tab by key, anywhere under `node`. */
export function findTabByKey(node: PaneNode, key: string): Found | null {
  if (node.type === 'leaf') {
    const index = node.tabs.findIndex((t) => t.id === key);
    return index === -1 ? null : { pane: node, tab: node.tabs[index] as Tab, index };
  }
  for (const child of node.children) {
    const found = findTabByKey(child.pane, key);
    if (found) return found;
  }
  return null;
}

export function findPane(node: PaneNode, paneId: string): PaneNode | null {
  if (node.id === paneId) return node;
  if (node.type === 'leaf') return null;
  for (const child of node.children) {
    const found = findPane(child.pane, paneId);
    if (found) return found;
  }
  return null;
}

/** First leaf pane in document order — the fallback when a named pane can't
 *  be resolved (e.g. it just closed). */
export function firstLeaf(node: PaneNode): LeafPane {
  return node.type === 'leaf' ? node : firstLeaf(node.children[0]!.pane);
}

/** Resolve a pane id to the leaf that actually holds tabs — `paneId` may name
 *  a split (stale after a tree change), in which case its first leaf stands
 *  in for it. Used to find "the active pane" for opening/focus purposes. */
export function resolvePane(root: PaneNode, paneId: string): LeafPane {
  const node = findPane(root, paneId);
  return node ? (node.type === 'leaf' ? node : firstLeaf(node)) : firstLeaf(root);
}

/** The chat currently showing in a pane's active tab, or null (no tabs, or
 *  its active tab isn't a chat). */
export function activeChatOf(pane: LeafPane): string | null {
  const tab = pane.tabs.find((t) => t.id === pane.activeTabId);
  return tab && tab.descriptor.kind === 'chat' ? tab.descriptor.chatId : null;
}

/**
 * True when every pane in the tree is showing a page that belongs to no chat
 * (Settings, Jobs, Pads, …). The group's chat header then has nothing to be
 * the header of.
 */
export function showsOnlyChatlessPages(node: PaneNode): boolean {
  if (node.type === 'split') return node.children.every((c) => showsOnlyChatlessPages(c.pane));
  const tab = node.tabs.find((t) => t.id === node.activeTabId);
  if (!tab || tab.descriptor.kind !== 'page') return false;
  const d = tab.descriptor;
  return !('chatId' in d && d.chatId !== undefined);
}

/** The chat showing in the FOCUSED pane's active tab, or null — "the selected
 *  chat" follows pane focus, not the address bar (which only tracks URL
 *  navigations, see ChatPaneRoute). */
export function focusedChatId(root: PaneNode, activePaneId: string): string | null {
  return activeChatOf(resolvePane(root, activePaneId));
}

/** How many leaf panes the tree currently has — a single pane holding a
 *  single tab draws no tab bar at all (spec/14 § Panes and tabs), so a
 *  pane needs to know whether it's the only one. */
export function countTabs(node: PaneNode): number {
  return node.type === 'leaf'
    ? node.tabs.length
    : node.children.reduce((n, c) => n + countTabs(c.pane), 0);
}

export function countPanes(node: PaneNode): number {
  return node.type === 'leaf' ? 1 : node.children.reduce((n, c) => n + countPanes(c.pane), 0);
}

/** Rebuild `node`, replacing the pane named `paneId` with whatever `replace`
 *  returns (`null` removes it, collapsing a split that drops to one child).
 *  Returns `null` only when `node` itself was removed. */
function rebuild(
  node: PaneNode,
  paneId: string,
  replace: (pane: PaneNode) => PaneNode | null,
): PaneNode | null {
  if (node.id === paneId) return replace(node);
  if (node.type === 'leaf') return node;
  const nextChildren: { pane: PaneNode; size: number }[] = [];
  for (const child of node.children) {
    const nextPane = rebuild(child.pane, paneId, replace);
    if (nextPane === null) continue;
    nextChildren.push({ pane: nextPane, size: child.size });
  }
  if (nextChildren.length === node.children.length) {
    return { ...node, children: nextChildren };
  }
  if (nextChildren.length === 0) return null;
  if (nextChildren.length === 1) {
    // A split reduced to one child is no split at all — replace it with the
    // surviving child directly (spec/14 § "Closing a pane's last tab closes
    // the pane").
    return nextChildren[0]!.pane;
  }
  // Redistribute the removed child's share evenly so the rest still sum to 1.
  const total = nextChildren.reduce((n, c) => n + c.size, 0);
  return {
    ...node,
    children: total > 0 ? nextChildren.map((c) => ({ ...c, size: c.size / total })) : nextChildren,
  };
}

interface LayoutState {
  groups: Group[];
  focusedGroupId: string;
  /** The focused group's pane tree — what every pane/tab action below acts on. */
  root: PaneNode;
  activePaneId: string;
  /**
   * Show a chat (a sidebar click, a link, a search result). If a group is
   * already showing it, that group is focused; otherwise the focused group
   * switches to it, restoring the layout it last had there. Never adds a tab
   * for another chat. `newGroup` shows it in a group of its own instead.
   */
  showChat(
    chatId: string,
    opts?: {
      seq?: number;
      newGroup?: boolean;
      replaceOnly?: boolean;
      /** Make this group show the chat, even if another group already does
       *  (a chat row dropped onto a group). */
      groupId?: string;
      /** With `newGroup`: where in the row the new group goes (default: after the focused one). */
      at?: number;
    },
  ): boolean;
  focusGroup(groupId: string): void;
  /** Add an empty group beside the focused one and focus it. */
  addGroup(): void;
  /** Close a group; closing the last one leaves one empty group. */
  closeGroup(groupId: string): void;
  /** Drag the divider after group `index`; `delta` and `minFraction` are fractions of the row. */
  resizeGroups(index: number, delta: number, minFraction: number): void;
  /** Open (or focus) a tab per `opts` (spec/14 § Opening things). */
  openTab(descriptor: TabDescriptor, opts?: OpenTabOptions): boolean;
  closeTab(paneId: string, tabId: string): void;
  /** Close a whole pane and every tab in it; the last pane left is emptied, not removed. */
  closePane(paneId: string): void;
  setActiveTab(paneId: string, tabId: string): void;
  setActivePane(paneId: string): void;
  /** Reorder a tab within its own pane. */
  reorderTab(paneId: string, tabId: string, toIndex: number): void;
  /** Move a tab (drag) into a different pane at `toIndex`. */
  moveTab(fromPaneId: string, tabId: string, toPaneId: string, toIndex: number): void;
  /** Drag a tab into the gap before group `at` (or past the last): it leaves
   *  its pane and becomes the only tab of a new group for the same chat. */
  moveTabToNewGroup(fromPaneId: string, tabId: string, at: number): void;
  /** Drag a tab onto a pane of ANOTHER group showing the same chat: `'center'`
   *  adds it as a tab there, an edge splits that pane. Returns false (and does
   *  nothing) when the groups show different chats. */
  moveTabToGroup(
    fromPaneId: string,
    tabId: string,
    toPaneId: string,
    zone: SplitEdge | 'center',
  ): boolean;
  /** Drag a tab onto a pane's edge: pull it out of its pane and split there. */
  splitWithTab(fromPaneId: string, tabId: string, targetPaneId: string, edge: SplitEdge): void;
  /** ⌘\, and a tab's own "Open to the side" menu item — split a pane,
   *  moving one of its tabs (its active one, or `tabId` for a specific tab
   *  that need not be the active one) into the new one. Unlike `splitWithTab`,
   *  this always splits even when the pane holds only one tab and sits among
   *  others: dragging a tab onto its own pane's edge is then usually an
   *  accidental gesture, but an explicit split request is not. */
  splitActivePane(paneId: string, edge: SplitEdge, tabId?: string): void;
  /** Drag a split divider — `childIndex` and the next child trade the delta. */
  resizeSplit(splitId: string, childIndex: number, delta: number): void;
  /** The pane + index of an already-open tab, or null. */
  findTab(descriptor: TabDescriptor): Found | null;
  /**
   * Open (or focus) a tab, UNLESS it is already the focused tab of the
   * focused pane, in which case close it instead — a toggle, for a keyboard
   * chord that used to open/close a docked rail (⌥E, ⌃\`).
   */
  toggleTab(descriptor: TabDescriptor, opts?: OpenTabOptions): void;
  clearPendingSeq(tabId: string): void;
  /** Close every tab in every pane whose descriptor matches `pred` — used
   *  when the thing a tab points at is gone (spec/04 § Delete). */
  closeMatching(pred: (descriptor: TabDescriptor) => boolean): void;
  /** ⌘⌥←/→ — step the active pane's active tab, wrapping at the ends. */
  cycleActiveTab(delta: number): void;
  /** Test-only: back to a single empty pane, localStorage cleared. */
  _reset(): void;
}

/**
 * A tab detached into its own window (`routes/TabWindowRoute.tsx`) is a
 * throwaway single-tab view, not a second copy of the whole layout — and
 * `window.open` to the same origin shares `localStorage` with the opener, so
 * a detached window that persisted like any other would read the opener's
 * FULL tree on open and overwrite it on every change. `?tabWindow=1` (set
 * only by `lib/newWindow.ts`'s `openTabInNewWindow`) opts that one window out
 * of both sides of persistence entirely.
 */
export function isTabWindow(): boolean {
  /* v8 ignore next -- jsdom's default location has no search string; exercised via explicit URLSearchParams construction in tests instead of navigating jsdom's location. */
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('tabWindow') === '1';
}

function persistState(state: { groups: Group[]; focusedGroupId: string }): void {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return;
  if (isTabWindow()) return;
  localStorage.setItem(
    LAYOUT_KEY,
    JSON.stringify({ groups: state.groups, focusedGroupId: state.focusedGroupId }),
  );
}

export function isTabDescriptor(v: unknown): v is TabDescriptor {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as Record<string, unknown>;
  switch (d['kind']) {
    case 'chat':
    case 'terminal':
    case 'browser':
      return typeof d['chatId'] === 'string';
    case 'file':
      return typeof d['chatId'] === 'string' && typeof d['path'] === 'string';
    case 'page':
      switch (d['page']) {
        case 'jobs':
        case 'settings':
        case 'pads':
        case 'triage':
        case 'inbox':
        case 'host-files':
          return true;
        case 'job':
        case 'job-runs':
        case 'job-prompt':
          return typeof d['jobId'] === 'string';
        case 'sequence':
          return typeof d['headId'] === 'string';
        case 'pad':
          return typeof d['padId'] === 'string';
        case 'new-pad':
          return d['chatId'] === undefined || typeof d['chatId'] === 'string';
        case 'files':
          return typeof d['chatId'] === 'string';
        case 'artifact':
          return (
            typeof d['chatId'] === 'string' &&
            typeof d['artifactId'] === 'string' &&
            typeof d['url'] === 'string'
          );
        default:
          return false;
      }
    default:
      return false;
  }
}

function parseNode(v: unknown): PaneNode | null {
  if (typeof v !== 'object' || v === null) return null;
  const n = v as Record<string, unknown>;
  if (n['type'] === 'leaf') {
    if (typeof n['id'] !== 'string' || !Array.isArray(n['tabs'])) return null;
    const tabs: Tab[] = [];
    for (const rawTab of n['tabs']) {
      if (typeof rawTab !== 'object' || rawTab === null) continue;
      const t = rawTab as Record<string, unknown>;
      if (typeof t['id'] !== 'string' || !isTabDescriptor(t['descriptor'])) continue;
      tabs.push({ id: t['id'], descriptor: t['descriptor'] });
    }
    const activeTabId = typeof n['activeTabId'] === 'string' ? n['activeTabId'] : null;
    return {
      type: 'leaf',
      id: n['id'],
      tabs,
      activeTabId:
        activeTabId !== null && tabs.some((t) => t.id === activeTabId)
          ? activeTabId
          : (tabs[0]?.id ?? null),
    };
  }
  if (n['type'] === 'split') {
    if (
      typeof n['id'] !== 'string' ||
      (n['direction'] !== 'row' && n['direction'] !== 'column') ||
      !Array.isArray(n['children'])
    ) {
      return null;
    }
    const children: { pane: PaneNode; size: number }[] = [];
    for (const rawChild of n['children']) {
      if (typeof rawChild !== 'object' || rawChild === null) continue;
      const c = rawChild as Record<string, unknown>;
      const pane = parseNode(c['pane']);
      if (pane === null || typeof c['size'] !== 'number') continue;
      children.push({ pane, size: c['size'] });
    }
    if (children.length < 2) return children[0]?.pane ?? null;
    return { type: 'split', id: n['id'], direction: n['direction'], children };
  }
  return null;
}

function parseLayouts(v: unknown): Record<string, GroupLayout> {
  const out: Record<string, GroupLayout> = {};
  if (typeof v !== 'object' || v === null) return out;
  for (const [chatId, raw] of Object.entries(v as Record<string, unknown>)) {
    const l = parseGroupLayout(raw);
    if (l) out[chatId] = l;
  }
  return out;
}

function parseGroupLayout(v: unknown): GroupLayout | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const root = parseNode(o['root']);
  if (root === null) return null;
  const activePaneId =
    typeof o['activePaneId'] === 'string' && findPane(root, o['activePaneId'])
      ? o['activePaneId']
      : firstLeaf(root).id;
  const toolHomes: Partial<Record<ToolClass, string>> = {};
  const rawHomes = o['toolHomes'];
  if (typeof rawHomes === 'object' && rawHomes !== null) {
    for (const c of ['bottom', 'side'] as const) {
      const id = (rawHomes as Record<string, unknown>)[c];
      if (typeof id === 'string' && findPane(root, id)) toolHomes[c] = id;
    }
  }
  return { root, activePaneId, ...(Object.keys(toolHomes).length > 0 ? { toolHomes } : {}) };
}

function normaliseSizes(groups: Group[]): Group[] {
  const total = groups.reduce((n, g) => n + (g.size > 0 ? g.size : 0), 0);
  return groups.map((g) => ({
    ...g,
    size: total > 0 ? Math.max(g.size, 0) / total : 1 / groups.length,
  }));
}

let lastClosedChat: string | null = null;
/** The chat whose tab was most recently closed: where a lone emptied group goes
 *  next must not be the chat that was just closed. */
export function lastClosedChatId(): string | null {
  return lastClosedChat;
}

let emptiedByClose = false;
/** True once, right after a close left the lone group with no tabs. A route that
 *  mounts the layout empty and opens its own tab a moment later (Settings) must
 *  not be mistaken for a close, so only a close arms this. */
export function takeEmptiedByClose(): boolean {
  const v = emptiedByClose;
  emptiedByClose = false;
  return v;
}

function emptyGroup(): Group {
  const root = defaultRoot();
  return { id: genId('group'), chatId: null, root, activePaneId: root.id, layouts: {}, size: 1 };
}

/** Every chat-scoped tab in the tree belongs to its chat; this is the chat the
 *  tree is "about": the chat tab (the active one first), else any tab's chat. */
function treeChat(node: PaneNode, preferred: string | null, active: string | null): string | null {
  const chatIds = new Set<string>();
  const chatTabs: string[] = [];
  const walk = (n: PaneNode): void => {
    if (n.type === 'split') {
      for (const c of n.children) walk(c.pane);
      return;
    }
    for (const t of n.tabs) {
      const d = t.descriptor;
      if (!('chatId' in d) || d.chatId === undefined) continue;
      chatIds.add(d.chatId);
      if (d.kind === 'chat') chatTabs.push(d.chatId);
    }
  };
  walk(node);
  if (preferred !== null && chatIds.has(preferred)) return preferred;
  if (active !== null && chatTabs.includes(active)) return active;
  return chatTabs[0] ?? [...chatIds][0] ?? null;
}

function activeTabChat(root: PaneNode, activePaneId: string): string | null {
  return focusedChatId(root, activePaneId);
}

/** A group's chat follows its tree: it keeps its chat while any tab still
 *  belongs to it, and otherwise takes the chat now showing. */
function withChat(g: Group): Group {
  const chatId = treeChat(g.root, g.chatId, activeTabChat(g.root, g.activePaneId));
  return chatId === g.chatId ? g : { ...g, chatId };
}

/** Read the persisted layout back. Exported so parsing is unit-testable on
 *  its own, matching `uiStore.loadBrowseState`'s convention. A garbled value
 *  is a first run, not a swallowed error (NO FALLBACK that hides real state —
 *  this one has no real state to lose, only a layout that starts empty). A
 *  layout saved before groups existed (one pane tree) becomes one group. */
export function loadLayout(): { groups: Group[]; focusedGroupId: string } {
  const fresh = (): { groups: Group[]; focusedGroupId: string } => {
    const g = emptyGroup();
    return { groups: [g], focusedGroupId: g.id };
  };
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return fresh();
  if (isTabWindow()) return fresh();
  const raw = localStorage.getItem(LAYOUT_KEY);
  try {
    if (raw !== null) {
      const parsed = JSON.parse(raw) as { groups?: unknown; focusedGroupId?: unknown };
      if (!Array.isArray(parsed.groups)) throw new Error('malformed layout');
      const groups: Group[] = [];
      for (const rawGroup of parsed.groups) {
        const l = parseGroupLayout(rawGroup);
        if (!l) continue;
        const o = rawGroup as Record<string, unknown>;
        if (typeof o['id'] !== 'string') continue;
        groups.push({
          id: o['id'],
          chatId: typeof o['chatId'] === 'string' ? o['chatId'] : null,
          layouts: parseLayouts(o['layouts']),
          size: typeof o['size'] === 'number' ? o['size'] : 1,
          ...(typeof o['usedAt'] === 'number' ? { usedAt: o['usedAt'] } : {}),
          ...l,
        });
      }
      if (groups.length === 0) throw new Error('malformed layout');
      const focusedGroupId =
        typeof parsed.focusedGroupId === 'string' &&
        groups.some((g) => g.id === parsed.focusedGroupId)
          ? parsed.focusedGroupId
          : groups[0]!.id;
      return { groups: normaliseSizes(groups.map(withChat)), focusedGroupId };
    }
    const legacy = localStorage.getItem(LEGACY_LAYOUT_KEY);
    if (legacy === null) return fresh();
    const l = parseGroupLayout(JSON.parse(legacy));
    if (l === null) throw new Error('malformed layout');
    const g = withChat({ ...emptyGroup(), ...l });
    return { groups: [g], focusedGroupId: g.id };
  } catch {
    return fresh();
  }
}

/** The last `usedAt` stamp handed out; keeps stamps strictly increasing. */
let lastStamp = 0;

export const useLayoutStore = create<LayoutState>((set, get) => {
  const initial = loadLayout();
  const initialFocused = initial.groups.find((g) => g.id === initial.focusedGroupId)!;

  /** Write the focused group's tree (and mirror it at the top level), persist. */
  function commit(patch: {
    root?: PaneNode;
    activePaneId?: string;
    toolHomes?: GroupLayout['toolHomes'];
  }): void {
    const s = get();
    const groups = s.groups.map((g) =>
      g.id === s.focusedGroupId ? withChat({ ...g, ...patch }) : g,
    );
    const f = groups.find((g) => g.id === s.focusedGroupId)!;
    set({ groups, root: f.root, activePaneId: f.activePaneId });
    persistState({ groups, focusedGroupId: s.focusedGroupId });
  }

  function commitGroups(groups: Group[], focusedGroupId: string): void {
    if (focusedGroupId !== get().focusedGroupId) {
      // Moving focus stamps the group, so "most recently used" is well defined.
      lastStamp = Math.max(Date.now(), lastStamp + 1);
      const stamp = lastStamp;
      groups = groups.map((g) => (g.id === focusedGroupId ? { ...g, usedAt: stamp } : g));
    }
    const f = groups.find((g) => g.id === focusedGroupId)!;
    set({ groups, focusedGroupId, root: f.root, activePaneId: f.activePaneId });
    persistState({ groups, focusedGroupId });
  }

  /** Make the group that owns `paneId` the focused one (a pane in another
   *  group was clicked or acted on). */
  function focusOwner(paneId: string): void {
    const s = get();
    const owner = s.groups.find((g) => findPane(g.root, paneId));
    if (owner && owner.id !== s.focusedGroupId) commitGroups(s.groups, owner.id);
  }

  return {
    groups: initial.groups,
    focusedGroupId: initial.focusedGroupId,
    root: initialFocused.root,
    activePaneId: initialFocused.activePaneId,

    showChat(chatId, opts = {}) {
      const s = get();
      const here =
        opts.groupId !== undefined ? s.groups.find((g) => g.id === opts.groupId) : undefined;
      // A chat showing in several groups focuses the one used most recently
      // (the focused group, if it is one of them, is by definition that).
      const showingIn = s.groups.filter((g) => g.chatId === chatId);
      const showing = opts.newGroup
        ? undefined
        : here !== undefined
          ? here.chatId === chatId
            ? here
            : undefined
          : (showingIn.find((g) => g.id === s.focusedGroupId) ??
            showingIn.reduce<Group | undefined>(
              (best, g) => (best === undefined || (g.usedAt ?? 0) > (best.usedAt ?? 0) ? g : best),
              undefined,
            ));
      if (showing) {
        commitGroups(s.groups, showing.id);
        // Bring the chat's own tab forward (or open it when only its pages —
        // Files, say — are left), so a click on its row always lands on the chat.
        return get().openTab(
          { kind: 'chat', chatId },
          {
            ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
            ...(opts.replaceOnly ? { replaceOnly: true } : {}),
          },
        );
      }
      const chatTab = (): Tab => ({
        id: tabKey({ kind: 'chat', chatId }),
        descriptor: { kind: 'chat', chatId },
        ...(opts.seq !== undefined ? { pendingSeq: opts.seq } : {}),
      });
      const fresh = (): GroupLayout => {
        const tab = chatTab();
        const leaf = makeLeaf([tab], tab.id);
        return { root: leaf, activePaneId: leaf.id };
      };
      if (opts.newGroup) {
        const g = withChat({ ...emptyGroup(), ...fresh(), chatId });
        const at = Math.max(
          0,
          Math.min(
            opts.at ?? s.groups.findIndex((x) => x.id === s.focusedGroupId) + 1,
            s.groups.length,
          ),
        );
        const groups = [...s.groups];
        groups.splice(at, 0, { ...g, size: 1 / (s.groups.length + 1) });
        const scaled = groups.map((x) =>
          x.id === g.id ? x : { ...x, size: (x.size * s.groups.length) / (s.groups.length + 1) },
        );
        commitGroups(normaliseSizes(scaled), g.id);
        return true;
      }
      const cur = here ?? s.groups.find((g) => g.id === s.focusedGroupId)!;
      const layouts = { ...cur.layouts };
      if (cur.chatId !== null)
        layouts[cur.chatId] = {
          root: cur.root,
          activePaneId: cur.activePaneId,
          ...(cur.toolHomes ? { toolHomes: cur.toolHomes } : {}),
        };
      const remembered = layouts[chatId];
      let next: GroupLayout;
      if (remembered) {
        next = remembered;
        if (opts.seq !== undefined) {
          const found = findTabByKey(remembered.root, tabKey({ kind: 'chat', chatId }));
          if (found) {
            next = {
              ...remembered,
              root:
                rebuild(remembered.root, found.pane.id, (pane) =>
                  pane.type === 'leaf'
                    ? {
                        ...pane,
                        tabs: pane.tabs.map((t) =>
                          t.id === found.tab.id ? { ...t, pendingSeq: opts.seq as number } : t,
                        ),
                      }
                    : pane,
                ) ?? remembered.root,
            };
          }
        }
      } else if (cur.chatId === null && countTabs(cur.root) > 0) {
        // A group holding only pages has no chat to leave; the chat joins them.
        const target = resolvePane(cur.root, cur.activePaneId);
        const tab = chatTab();
        const current = target.tabs.find((t) => t.id === target.activeTabId);
        // Back/forward onto a chat takes the page's place; it never adds a tab.
        const replaceAt =
          opts.replaceOnly && current !== undefined
            ? target.tabs.findIndex((t) => t.id === current.id)
            : -1;
        if (replaceAt !== -1 && isTabDirty(current as Tab)) return false;
        next = {
          activePaneId: target.id,
          root:
            rebuild(cur.root, target.id, (pane) => {
              if (pane.type !== 'leaf') return pane;
              const tabs = pane.tabs.slice();
              if (replaceAt === -1) tabs.push(tab);
              else tabs[replaceAt] = tab;
              return { ...pane, tabs, activeTabId: tab.id };
            }) ?? cur.root,
        };
      } else {
        next = fresh();
      }
      const { toolHomes: _stale, ...curRest } = cur;
      const updated = withChat({ ...curRest, ...next, chatId, layouts });
      commitGroups(
        s.groups.map((g) => (g.id === cur.id ? updated : g)),
        cur.id,
      );
      return true;
    },

    focusGroup(groupId) {
      const s = get();
      if (s.focusedGroupId === groupId || !s.groups.some((g) => g.id === groupId)) return;
      commitGroups(s.groups, groupId);
    },

    addGroup() {
      const s = get();
      const g = emptyGroup();
      const at = s.groups.findIndex((x) => x.id === s.focusedGroupId) + 1;
      const n = s.groups.length;
      const groups = s.groups.map((x) => ({ ...x, size: (x.size * n) / (n + 1) }));
      groups.splice(at, 0, { ...g, size: 1 / (n + 1) });
      commitGroups(normaliseSizes(groups), g.id);
    },

    closeGroup(groupId) {
      const s = get();
      const index = s.groups.findIndex((g) => g.id === groupId);
      if (index === -1) return;
      if (s.groups.length === 1) {
        const g = emptyGroup();
        commitGroups([g], g.id);
        return;
      }
      const groups = normaliseSizes(s.groups.filter((g) => g.id !== groupId));
      const focusedGroupId =
        s.focusedGroupId === groupId
          ? groups[Math.min(index, groups.length - 1)]!.id
          : s.focusedGroupId;
      commitGroups(groups, focusedGroupId);
    },

    resizeGroups(index, delta, minFraction) {
      const s = get();
      const a = s.groups[index];
      const b = s.groups[index + 1];
      if (!a || !b) return;
      const min = Math.min(minFraction, (a.size + b.size) / 2);
      const d = Math.max(min - a.size, Math.min(delta, b.size - min));
      const groups = s.groups.map((g, i) =>
        i === index ? { ...g, size: g.size + d } : i === index + 1 ? { ...g, size: g.size - d } : g,
      );
      commitGroups(groups, s.focusedGroupId);
    },

    findTab(descriptor) {
      return findTabByKey(get().root, tabKey(descriptor));
    },

    toggleTab(descriptor, opts) {
      const state = get();
      const found = findTabByKey(state.root, tabKey(descriptor));
      if (
        found &&
        found.pane.activeTabId === found.tab.id &&
        state.activePaneId === found.pane.id
      ) {
        get().closeTab(found.pane.id, found.tab.id);
      } else {
        get().openTab(descriptor, opts);
      }
    },

    openTab(descriptor, opts = {}) {
      const key = tabKey(descriptor);
      const state = get();
      // A page that is one per window (Triage) already open in another group
      // is brought forward there, never opened a second time.
      if (descriptor.kind === 'page' && ONE_PER_WINDOW.has(descriptor.page)) {
        const other = state.groups.find(
          (g) => g.id !== state.focusedGroupId && findTabByKey(g.root, key) !== null,
        );
        if (other) {
          get().focusGroup(other.id);
          return get().openTab(descriptor, opts);
        }
      }
      const existing = findTabByKey(state.root, key);
      if (existing) {
        const withSeq: PaneNode | null = rebuild(state.root, existing.pane.id, (pane) => {
          if (pane.type !== 'leaf') return pane;
          return {
            ...pane,
            activeTabId: existing.tab.id,
            tabs: pane.tabs.map((t) =>
              t.id === existing.tab.id
                ? { ...t, ...(opts.seq !== undefined ? { pendingSeq: opts.seq } : {}) }
                : t,
            ),
          };
        });
        const root = withSeq ?? state.root;
        commit({ root, activePaneId: existing.pane.id });
        return true;
      }

      const tab: Tab = {
        id: key,
        descriptor,
        ...(opts.seq !== undefined ? { pendingSeq: opts.seq } : {}),
      };

      // Terminal / Files / Browser / Editor with no placement asked for: open
      // where the user last put one, else beside an existing one, else in a
      // new pane along the bottom (terminal) or right (the rest).
      const cls = toolClass(descriptor);
      if (cls !== null && opts.paneId === undefined && opts.placement === undefined) {
        const focused = get().groups.find((g) => g.id === get().focusedGroupId);
        const homeId = focused?.toolHomes?.[cls];
        const home = homeId !== undefined ? findPane(state.root, homeId) : null;
        const sibling =
          home && home.type === 'leaf'
            ? home
            : findFirstMatch(state.root, (d) => toolClass(d) === cls)?.pane;
        if (sibling) {
          const root =
            rebuild(state.root, sibling.id, (pane) =>
              pane.type === 'leaf'
                ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id }
                : pane,
            ) ?? state.root;
          commit({ root, activePaneId: sibling.id });
          return true;
        }
        const newLeaf = makeLeaf([tab], tab.id);
        commit({
          root: splitRoot(
            state.root,
            newLeaf,
            cls === 'bottom' ? 'bottom' : 'right',
            TOOL_PANE_FRACTION[cls],
          ),
          activePaneId: newLeaf.id,
        });
        return true;
      }

      const target = resolvePane(state.root, opts.paneId ?? state.activePaneId);
      if (opts.replaceOnly) {
        const current = target.tabs.find((t) => t.id === target.activeTabId);
        if (current !== undefined && isTabDirty(current)) return false;
      }

      if (opts.placement === 'split') {
        const edge = opts.edge ?? 'right';
        // A pane already sits on that side: use it rather than subdividing again.
        const neighbour = neighbourLeaf(state.root, target.id, edge);
        if (neighbour) {
          const neighbourActive = neighbour.tabs.find((t) => t.id === neighbour.activeTabId);
          const replaceNeighbour = neighbourActive !== undefined && !isTabDirty(neighbourActive);
          const root =
            rebuild(state.root, neighbour.id, (pane) => {
              if (pane.type !== 'leaf') return pane;
              const tabs = pane.tabs.slice();
              const at = replaceNeighbour ? tabs.findIndex((t) => t.id === pane.activeTabId) : -1;
              if (at === -1) tabs.push(tab);
              else tabs[at] = tab;
              return { ...pane, tabs, activeTabId: tab.id };
            }) ?? state.root;
          commit({ root, activePaneId: neighbour.id });
          return true;
        }
        const newLeaf = makeLeaf([tab], tab.id);
        const root = splitTree(state.root, target.id, newLeaf, edge);
        commit({ root, activePaneId: newLeaf.id });
        return true;
      }

      const activeTab = target.tabs.find((t) => t.id === target.activeTabId);
      const replace =
        opts.placement !== 'tab' && (activeTab === undefined || !isTabDirty(activeTab));

      const root = rebuild(state.root, target.id, (pane) => {
        if (pane.type !== 'leaf') return pane;
        const tabs = pane.tabs.slice();
        // A replacing open takes the replaced tab's place in the bar rather
        // than jumping to the end of it.
        const at = replace ? tabs.findIndex((t) => t.id === pane.activeTabId) : -1;
        if (at === -1) tabs.push(tab);
        else tabs[at] = tab;
        return { ...pane, tabs, activeTabId: tab.id };
      });
      const finalRoot = root ?? state.root;
      commit({ root: finalRoot, activePaneId: target.id });
      return true;
    },

    closeTab(paneId, tabId) {
      focusOwner(paneId);
      const state = get();
      const pane = findPane(state.root, paneId);
      if (!pane || pane.type !== 'leaf') return;
      const tabs = pane.tabs.filter((t) => t.id !== tabId);
      const closing = pane.tabs.find((t) => t.id === tabId)?.descriptor;
      lastClosedChat = closing?.kind === 'chat' ? closing.chatId : null;
      let root: PaneNode | null;
      if (tabs.length === 0 && pane.id === state.root.id && state.groups.length > 1) {
        // The group's last tab: the group goes with it (spec/14 § Panes and tabs).
        get().closeGroup(state.focusedGroupId);
        return;
      }
      if (tabs.length === 0) {
        // Closing the last tab closes the pane (spec/14 § Panes and tabs) —
        // unless it's the only pane left, which has nowhere to collapse into.
        if (pane.id === state.root.id) emptiedByClose = true;
        root =
          pane.id === state.root.id
            ? { ...pane, tabs: [], activeTabId: null }
            : rebuild(state.root, paneId, () => null);
      } else {
        const closedAt = pane.tabs.findIndex((t) => t.id === tabId);
        // The neighbour that slides into the closed tab's place, else the one before it.
        const activeTabId =
          pane.activeTabId === tabId
            ? (tabs[Math.min(closedAt, tabs.length - 1)]?.id ?? null)
            : pane.activeTabId;
        root = rebuild(state.root, paneId, (p) =>
          p.type === 'leaf' ? { ...p, tabs, activeTabId } : p,
        );
      }
      const finalRoot = root ?? defaultRoot();
      const activePaneId = findPane(finalRoot, state.activePaneId)
        ? state.activePaneId
        : firstLeaf(finalRoot).id;
      commit({ root: finalRoot, activePaneId });
    },

    closePane(paneId) {
      focusOwner(paneId);
      const state = get();
      const pane = findPane(state.root, paneId);
      if (!pane || pane.type !== 'leaf') return;
      if (pane.id === state.root.id && state.groups.length > 1) {
        get().closeGroup(state.focusedGroupId);
        return;
      }
      if (pane.id === state.root.id) {
        lastClosedChat = null;
        emptiedByClose = true;
      }
      const root =
        pane.id === state.root.id
          ? { ...pane, tabs: [], activeTabId: null }
          : (rebuild(state.root, paneId, () => null) ?? defaultRoot());
      const activePaneId = findPane(root, state.activePaneId)
        ? state.activePaneId
        : firstLeaf(root).id;
      commit({ root, activePaneId });
    },

    setActiveTab(paneId, tabId) {
      focusOwner(paneId);
      const state = get();
      const root = rebuild(state.root, paneId, (pane) =>
        pane.type === 'leaf' && pane.tabs.some((t) => t.id === tabId)
          ? { ...pane, activeTabId: tabId }
          : pane,
      );
      const finalRoot = root ?? state.root;
      commit({ root: finalRoot, activePaneId: paneId });
    },

    setActivePane(paneId) {
      focusOwner(paneId);
      if (!findPane(get().root, paneId)) return;
      commit({ activePaneId: paneId });
    },

    reorderTab(paneId, tabId, toIndex) {
      focusOwner(paneId);
      const state = get();
      const root = rebuild(state.root, paneId, (pane) => {
        if (pane.type !== 'leaf') return pane;
        const tabs = pane.tabs.slice();
        const from = tabs.findIndex((t) => t.id === tabId);
        if (from === -1) return pane;
        const [moved] = tabs.splice(from, 1);
        tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, moved as Tab);
        return { ...pane, tabs };
      });
      const finalRoot = root ?? state.root;
      commit({ root: finalRoot });
    },

    moveTab(fromPaneId, tabId, toPaneId, toIndex) {
      focusOwner(fromPaneId);
      const state = get();
      if (fromPaneId === toPaneId) {
        get().reorderTab(fromPaneId, tabId, toIndex);
        return;
      }
      const fromPane = findPane(state.root, fromPaneId);
      if (!fromPane || fromPane.type !== 'leaf') return;
      const tab = fromPane.tabs.find((t) => t.id === tabId);
      if (!tab) return;

      let root: PaneNode | null = state.root;
      const remaining = fromPane.tabs.filter((t) => t.id !== tabId);
      if (remaining.length === 0) {
        root =
          fromPane.id === root.id
            ? { ...fromPane, tabs: [], activeTabId: null }
            : rebuild(root, fromPaneId, () => null);
      } else {
        const activeTabId =
          fromPane.activeTabId === tabId
            ? (remaining[remaining.length - 1]?.id ?? null)
            : fromPane.activeTabId;
        root = rebuild(root, fromPaneId, (p) =>
          p.type === 'leaf' ? { ...p, tabs: remaining, activeTabId } : p,
        );
      }
      root = root ?? defaultRoot();

      root = rebuild(root, toPaneId, (pane) => {
        if (pane.type !== 'leaf') return pane;
        const tabs = pane.tabs.slice();
        tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, tab);
        return { ...pane, tabs, activeTabId: tab.id };
      });
      const finalRoot = root ?? defaultRoot();
      commit({
        root: finalRoot,
        activePaneId: toPaneId,
        toolHomes: withToolHome(focusedHomes(get()), tab, toPaneId),
      });
    },

    moveTabToNewGroup(fromPaneId, tabId, at) {
      const s = get();
      const source = s.groups.find((g) => findPane(g.root, fromPaneId));
      if (!source || source.chatId === null) return;
      const fromPane = findPane(source.root, fromPaneId);
      if (!fromPane || fromPane.type !== 'leaf') return;
      const tab = fromPane.tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const emptied = withoutTab(source, fromPane, tab);
      const leaf = makeLeaf([tab], tab.id);
      const created: Group = withChat({
        ...emptyGroup(),
        root: leaf,
        activePaneId: leaf.id,
        chatId: source.chatId,
        toolHomes: withToolHome(undefined, tab, leaf.id),
      });
      const rest = s.groups.map((g) => (g.id === source.id ? emptied : g));
      // `at` counts gaps in the row as it stood; keep it valid.
      const index = Math.max(0, Math.min(at, rest.length));
      const n = rest.length;
      const scaled = rest.map((g) => ({ ...g, size: (g.size * n) / (n + 1) }));
      scaled.splice(index, 0, { ...created, size: 1 / (n + 1) });
      commitGroups(normaliseSizes(scaled), created.id);
    },

    moveTabToGroup(fromPaneId, tabId, toPaneId, zone) {
      const s = get();
      const source = s.groups.find((g) => findPane(g.root, fromPaneId));
      const target = s.groups.find((g) => findPane(g.root, toPaneId));
      if (!source || !target || source.id === target.id) return false;
      if (source.chatId !== target.chatId) return false;
      const fromPane = findPane(source.root, fromPaneId);
      const toPane = findPane(target.root, toPaneId);
      if (!fromPane || fromPane.type !== 'leaf' || !toPane || toPane.type !== 'leaf') return false;
      const tab = fromPane.tabs.find((t) => t.id === tabId);
      if (!tab) return false;
      // The same thing is one tab per group: an equal tab already there is focused instead.
      const dup = findTabByKey(target.root, tab.id);
      const emptied = withoutTab(source, fromPane, tab);
      let landed: Group;
      if (dup) {
        landed = {
          ...target,
          activePaneId: dup.pane.id,
          root:
            rebuild(target.root, dup.pane.id, (p) =>
              p.type === 'leaf' ? { ...p, activeTabId: tab.id } : p,
            ) ?? target.root,
        };
      } else if (zone === 'center') {
        landed = {
          ...target,
          activePaneId: toPane.id,
          root:
            rebuild(target.root, toPane.id, (p) =>
              p.type === 'leaf' ? { ...p, tabs: [...p.tabs, tab], activeTabId: tab.id } : p,
            ) ?? target.root,
          toolHomes: withToolHome(target.toolHomes, tab, toPane.id),
        };
      } else {
        const leaf = makeLeaf([tab], tab.id);
        landed = {
          ...target,
          activePaneId: leaf.id,
          root: splitTree(target.root, toPane.id, leaf, zone),
          toolHomes: withToolHome(target.toolHomes, tab, leaf.id),
        };
      }
      commitGroups(
        s.groups.map((g) => (g.id === source.id ? emptied : g.id === target.id ? landed : g)),
        target.id,
      );
      return true;
    },

    splitWithTab(fromPaneId, tabId, targetPaneId, edge) {
      focusOwner(fromPaneId);
      const state = get();
      const fromPane = findPane(state.root, fromPaneId);
      if (!fromPane || fromPane.type !== 'leaf') return;
      const tab = fromPane.tabs.find((t) => t.id === tabId);
      if (!tab) return;

      // Dragging a pane's only tab onto its OWN edge would close it and
      // immediately reopen the identical pane — a no-op dressed as a split —
      // unless it is the group's last pane: there the drag is the only way to
      // get a second pane, and it leaves the tab on that side with an empty
      // pane beside it (spec/14 § Panes and tabs).
      if (
        fromPaneId === targetPaneId &&
        fromPane.tabs.length === 1 &&
        state.root.id !== fromPane.id
      )
        return;

      const { root, newLeafId } = movePaneTabToSplit(state.root, fromPane, tab, targetPaneId, edge);
      commit({
        root,
        activePaneId: newLeafId,
        toolHomes: withToolHome(focusedHomes(get()), tab, newLeafId),
      });
    },

    splitActivePane(paneId, edge, tabId) {
      focusOwner(paneId);
      const state = get();
      const pane = findPane(state.root, paneId);
      if (!pane || pane.type !== 'leaf') return;
      const tab = pane.tabs.find((t) => t.id === (tabId ?? pane.activeTabId));
      if (!tab) return;

      const { root, newLeafId } = movePaneTabToSplit(state.root, pane, tab, paneId, edge);
      commit({
        root,
        activePaneId: newLeafId,
        toolHomes: withToolHome(focusedHomes(get()), tab, newLeafId),
      });
    },

    resizeSplit(splitId, childIndex, delta) {
      const state = get();
      const root = rebuild(state.root, splitId, (pane) => {
        if (pane.type !== 'split') return pane;
        const next = pane.children.map((c) => ({ ...c }));
        const a = next[childIndex];
        const b = next[childIndex + 1];
        if (!a || !b) return pane;
        const clampedDelta = Math.max(
          MIN_PANE_FRACTION - a.size,
          Math.min(delta, b.size - MIN_PANE_FRACTION),
        );
        a.size += clampedDelta;
        b.size -= clampedDelta;
        return { ...pane, children: next };
      });
      const finalRoot = root ?? state.root;
      commit({ root: finalRoot });
    },

    clearPendingSeq(tabId) {
      const state = get();
      const found = findTabByKey(state.root, tabId);
      if (!found) return;
      const root = rebuild(state.root, found.pane.id, (pane) =>
        pane.type === 'leaf'
          ? {
              ...pane,
              tabs: pane.tabs.map((t) => {
                if (t.id !== tabId) return t;
                const next = { ...t };
                delete next.pendingSeq;
                return next;
              }),
            }
          : pane,
      );
      const finalRoot = root ?? state.root;
      commit({ root: finalRoot });
    },

    closeMatching(pred) {
      let state = get();
      // Repeatedly close the first match — the tree shape (and pane ids)
      // changes on every close, so collecting matches up front would act on
      // stale panes.
      for (;;) {
        const match = findFirstMatch(state.root, pred);
        if (!match) return;
        get().closeTab(match.pane.id, match.tab.id);
        state = get();
      }
    },

    cycleActiveTab(delta) {
      const state = get();
      const pane = resolvePane(state.root, state.activePaneId);
      if (pane.tabs.length < 2) return;
      const idx = pane.tabs.findIndex((t) => t.id === pane.activeTabId);
      const next = pane.tabs[(idx + delta + pane.tabs.length) % pane.tabs.length];
      if (next) get().setActiveTab(pane.id, next.id);
    },

    _reset() {
      /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(LAYOUT_KEY);
        localStorage.removeItem(LEGACY_LAYOUT_KEY);
      }
      const g = emptyGroup();
      set({ groups: [g], focusedGroupId: g.id, root: g.root, activePaneId: g.activePaneId });
    },
  };
});

function focusedHomes(s: { groups: Group[]; focusedGroupId: string }): GroupLayout['toolHomes'] {
  return s.groups.find((g) => g.id === s.focusedGroupId)?.toolHomes;
}

/** `homes` with `tab`'s class (if it is a tool tab) now living in `paneId`. */
function withToolHome(
  homes: GroupLayout['toolHomes'],
  tab: Tab,
  paneId: string,
): GroupLayout['toolHomes'] {
  const cls = toolClass(tab.descriptor);
  return cls === null ? homes : { ...homes, [cls]: paneId };
}

/** `group` with `tab` taken out of `fromPane` — an emptied pane closes, except
 *  the last one left, which stays (spec/14 § Panes and tabs). */
function withoutTab(group: Group, fromPane: LeafPane, tab: Tab): Group {
  const remaining = fromPane.tabs.filter((t) => t.id !== tab.id);
  let root: PaneNode | null;
  if (remaining.length === 0) {
    root =
      fromPane.id === group.root.id
        ? { ...fromPane, tabs: [], activeTabId: null }
        : rebuild(group.root, fromPane.id, () => null);
  } else {
    const activeTabId =
      fromPane.activeTabId === tab.id
        ? (remaining[remaining.length - 1]?.id ?? null)
        : fromPane.activeTabId;
    root = rebuild(group.root, fromPane.id, (p) =>
      p.type === 'leaf' ? { ...p, tabs: remaining, activeTabId } : p,
    );
  }
  const finalRoot = root ?? defaultRoot();
  return withChat({
    ...group,
    root: finalRoot,
    activePaneId: findPane(finalRoot, group.activePaneId)
      ? group.activePaneId
      : firstLeaf(finalRoot).id,
  });
}

/** Add `leaf` along `edge` of the whole group, taking `fraction` of it. */
function splitRoot(root: PaneNode, leaf: LeafPane, edge: SplitEdge, fraction: number): PaneNode {
  const direction: 'row' | 'column' = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';
  const rest = root.type === 'split' && root.direction === direction ? root.children : null;
  const existing = rest
    ? rest.map((c) => ({ ...c, size: c.size * (1 - fraction) }))
    : [{ pane: root, size: 1 - fraction }];
  const added = { pane: leaf as PaneNode, size: fraction };
  const children = before ? [added, ...existing] : [...existing, added];
  return { type: 'split', id: genId('split'), direction, children };
}

/** The leaf directly beside `paneId` on `edge`, or null when nothing sits there.
 *  Looks through the nearest ancestor split running that axis with a sibling on
 *  that side, and takes the sibling's edge-most leaf. */
function neighbourLeaf(root: PaneNode, paneId: string, edge: SplitEdge): LeafPane | null {
  const direction = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const step = edge === 'left' || edge === 'top' ? -1 : 1;
  const path: { split: SplitPane; index: number }[] = [];
  const walk = (node: PaneNode): boolean => {
    if (node.id === paneId) return true;
    if (node.type === 'leaf') return false;
    for (let i = 0; i < node.children.length; i++) {
      path.push({ split: node, index: i });
      if (walk(node.children[i]!.pane)) return true;
      path.pop();
    }
    return false;
  };
  if (!walk(root)) return null;
  for (let i = path.length - 1; i >= 0; i--) {
    const { split, index } = path[i]!;
    if (split.direction !== direction) continue;
    const sibling = split.children[index + step]?.pane;
    if (!sibling) continue;
    let leaf: PaneNode = sibling;
    while (leaf.type === 'split') {
      const kids: { pane: PaneNode; size: number }[] = leaf.children;
      const last = leaf.direction === direction && step === -1;
      leaf = (last ? kids[kids.length - 1] : kids[0])!.pane;
    }
    return leaf;
  }
  return null;
}

function findFirstMatch(node: PaneNode, pred: (d: TabDescriptor) => boolean): Found | null {
  if (node.type === 'leaf') {
    const index = node.tabs.findIndex((t) => pred(t.descriptor));
    return index === -1 ? null : { pane: node, tab: node.tabs[index] as Tab, index };
  }
  for (const child of node.children) {
    const found = findFirstMatch(child.pane, pred);
    if (found) return found;
  }
  return null;
}

/** Pull `tab` out of `fromPane` and split it into a new leaf at `edge` of
 *  `targetPaneId`. Shared core of `splitWithTab` and `splitActivePane` — the
 *  two differ only in whether a same-pane, single-tab split is allowed. */
function movePaneTabToSplit(
  treeRoot: PaneNode,
  fromPane: LeafPane,
  tab: Tab,
  targetPaneId: string,
  edge: SplitEdge,
): { root: PaneNode; newLeafId: string } {
  let root: PaneNode | null = treeRoot;
  const remaining = fromPane.tabs.filter((t) => t.id !== tab.id);
  if (remaining.length === 0) {
    root =
      fromPane.id === root.id
        ? { ...fromPane, tabs: [], activeTabId: null }
        : rebuild(root, fromPane.id, () => null);
  } else {
    const activeTabId =
      fromPane.activeTabId === tab.id
        ? (remaining[remaining.length - 1]?.id ?? null)
        : fromPane.activeTabId;
    root = rebuild(root, fromPane.id, (p) =>
      p.type === 'leaf' ? { ...p, tabs: remaining, activeTabId } : p,
    );
  }
  root = root ?? defaultRoot();

  const newLeaf = makeLeaf([tab], tab.id);
  // The target pane may have been the one just emptied-and-removed above
  // (splitting a pane with its own tab); fall back to wherever it still
  // resolves, or the tree root.
  const resolvedTargetId = findPane(root, targetPaneId) ? targetPaneId : root.id;
  return { root: splitTree(root, resolvedTargetId, newLeaf, edge), newLeafId: newLeaf.id };
}

/** Split `targetPaneId` in the tree rooted at `node`, adding `newLeaf` on
 *  `edge` of it, 50/50. `direction` is `row` for left/right, `column` for
 *  top/bottom; a target whose PARENT already splits the same direction just
 *  gains a sibling there instead of nesting a redundant single-axis split. */
function splitTree(
  node: PaneNode,
  targetPaneId: string,
  newLeaf: LeafPane,
  edge: SplitEdge,
): PaneNode {
  const direction: 'row' | 'column' = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';

  if (node.id === targetPaneId) {
    const children = before
      ? [
          { pane: newLeaf, size: 0.5 },
          { pane: node, size: 0.5 },
        ]
      : [
          { pane: node, size: 0.5 },
          { pane: newLeaf, size: 0.5 },
        ];
    return { type: 'split', id: genId('split'), direction, children };
  }
  if (node.type === 'leaf') return node;

  // The target is a direct child of THIS split, and this split already runs
  // the same axis: grow it by one child instead of nesting a 1-axis split
  // inside another of the same axis (spec/14 § Panes and tabs — panes "nested
  // as deep as you like", not deeper than the drag asked for).
  const directIndex = node.children.findIndex((c) => c.pane.id === targetPaneId);
  if (directIndex !== -1 && node.direction === direction) {
    const share = (node.children[directIndex] as { pane: PaneNode; size: number }).size / 2;
    const children = node.children.map((c, i) => (i === directIndex ? { ...c, size: share } : c));
    const insertAt = before ? directIndex : directIndex + 1;
    children.splice(insertAt, 0, { pane: newLeaf, size: share });
    return { ...node, children };
  }

  return {
    ...node,
    children: node.children.map((c) => ({
      ...c,
      pane: splitTree(c.pane, targetPaneId, newLeaf, edge),
    })),
  };
}
