// layoutStore — the pane/tab tree behind the main area (spec/14 § Panes and
// tabs). Pure reducer logic: open/close/move/split/resize plus the
// dedupe-by-descriptor and persistence rules.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  useLayoutStore,
  loadLayout,
  type LeafPane,
  type SplitPane,
  setTabDirty,
  focusedChatId,
  isTabDescriptor,
  tabKey,
} from '../stores/layoutStore.js';

const store = (): ReturnType<typeof useLayoutStore.getState> => useLayoutStore.getState();

/** Every descriptor in this file is a chat tab — narrow past the union. */
function cid(d: { kind: string; chatId?: string }): string {
  if (d.kind !== 'chat' || typeof d.chatId !== 'string') throw new Error('not a chat descriptor');
  return d.chatId;
}

function rootLeaf(): LeafPane {
  const root = store().root;
  expect(root.type).toBe('leaf');
  return root as LeafPane;
}

beforeEach(() => {
  store()._reset();
});

describe('layoutStore — opening', () => {
  it('starts with a single empty pane, active', () => {
    const leaf = rootLeaf();
    expect(leaf.tabs).toEqual([]);
    expect(leaf.activeTabId).toBeNull();
    expect(store().activePaneId).toBe(leaf.id);
  });

  it('opens a chat into the active pane as its only tab', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    const leaf = rootLeaf();
    expect(leaf.tabs.map((t) => t.descriptor)).toEqual([{ kind: 'chat', chatId: 'c1' }]);
    expect(leaf.activeTabId).toBe(leaf.tabs[0]!.id);
  });

  it('default placement REPLACES the active tab', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' });
    const leaf = rootLeaf();
    expect(leaf.tabs).toHaveLength(1);
    expect(leaf.tabs[0]!.descriptor).toEqual({ kind: 'chat', chatId: 'c2' });
  });

  it("'tab' placement adds a new tab instead of replacing", () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    const leaf = rootLeaf();
    expect(leaf.tabs.map((t) => cid(t.descriptor))).toEqual(['c1', 'c2']);
    expect(leaf.activeTabId).toBe(leaf.tabs[1]!.id);
  });

  it('opening a descriptor already open focuses it instead of duplicating', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    const leaf = rootLeaf();
    const firstTabId = leaf.tabs[0]!.id;
    store().setActiveTab(leaf.id, leaf.tabs[1]!.id);

    store().openTab({ kind: 'chat', chatId: 'c1' });

    const after = rootLeaf();
    expect(after.tabs).toHaveLength(2); // not duplicated
    expect(after.activeTabId).toBe(firstTabId);
  });

  it('a seq passed on an already-open tab is recorded (re-jump)', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c1' }, { seq: 42 });
    const leaf = rootLeaf();
    expect(leaf.tabs[0]!.pendingSeq).toBe(42);
    store().clearPendingSeq(leaf.tabs[0]!.id);
    expect(rootLeaf().tabs[0]!.pendingSeq).toBeUndefined();
  });
});

describe('layoutStore — Triage is one per window', () => {
  it('opening Triage from another group brings the existing one forward', () => {
    store().openTab({ kind: 'page', page: 'triage' });
    const triageGroup = store().focusedGroupId;
    store().showChat('c1', { newGroup: true });
    expect(store().focusedGroupId).not.toBe(triageGroup);
    store().openTab({ kind: 'page', page: 'triage' });
    expect(store().focusedGroupId).toBe(triageGroup);
    expect(store().groups.map((g) => g.chatId)).toEqual([null, 'c1']);
    const withTriage = store().groups.filter((g) =>
      JSON.stringify(g.root).includes('"page":"triage"'),
    );
    expect(withTriage).toHaveLength(1);
  });
});

describe('layoutStore — closing', () => {
  it('closing the last tab in the only pane leaves an empty pane, not no pane', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    const leaf = rootLeaf();
    store().closeTab(leaf.id, leaf.tabs[0]!.id);
    const after = rootLeaf();
    expect(after.tabs).toEqual([]);
    expect(after.id).toBe(leaf.id);
  });

  it('closing the last tab of one of several groups removes that group (no empty group)', () => {
    store().showChat('c1');
    store().showChat('c2', { newGroup: true });
    expect(store().groups).toHaveLength(2);
    const focused = store().focusedGroupId;
    const leaf = rootLeaf();
    store().closeTab(leaf.id, leaf.tabs[0]!.id);
    expect(store().groups).toHaveLength(1);
    expect(store().groups.some((g) => g.id === focused)).toBe(false);
    expect(store().groups[0]!.chatId).toBe('c1');
    expect(store().focusedGroupId).toBe(store().groups[0]!.id);
  });

  it('closing the last pane of one of several groups removes that group', () => {
    store().showChat('c1');
    store().showChat('c2', { newGroup: true });
    store().closePane(rootLeaf().id);
    expect(store().groups).toHaveLength(1);
    expect(store().groups[0]!.chatId).toBe('c1');
  });

  it('closing a pane with siblings collapses the split (spec: "closes the pane")', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const split = store().root as SplitPane;
    expect(split.type).toBe('split');
    const rightPane = split.children[1]!.pane as LeafPane;

    store().closeTab(rightPane.id, rightPane.tabs[0]!.id);

    const root = store().root;
    expect(root.type).toBe('leaf');
    expect((root as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual(['c1']);
  });

  it('closing the active tab activates the last remaining tab', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'tab' });
    const leaf = rootLeaf();
    store().setActiveTab(leaf.id, leaf.tabs[1]!.id); // c2 active
    store().closeTab(leaf.id, leaf.tabs[1]!.id);
    const after = rootLeaf();
    expect(after.tabs.map((t) => cid(t.descriptor))).toEqual(['c1', 'c3']);
    expect(after.activeTabId).toBe(after.tabs[1]!.id); // c3, the last remaining
  });
});

describe('layoutStore — splitting', () => {
  it('splits the active pane right into a new pane, 50/50', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const split = store().root as SplitPane;
    expect(split.type).toBe('split');
    expect(split.direction).toBe('row');
    expect(split.children).toHaveLength(2);
    expect(split.children[0]!.size).toBeCloseTo(0.5);
    expect(split.children[1]!.size).toBeCloseTo(0.5);
    expect(cid((split.children[0]!.pane as LeafPane).tabs[0]!.descriptor)).toBe('c1');
    expect(cid((split.children[1]!.pane as LeafPane).tabs[0]!.descriptor)).toBe('c2');
    expect(store().activePaneId).toBe(split.children[1]!.pane.id);
  });

  it('splitting left puts the new pane BEFORE the target', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'left' });
    const split = store().root as SplitPane;
    expect(cid((split.children[0]!.pane as LeafPane).tabs[0]!.descriptor)).toBe('c2');
    expect(cid((split.children[1]!.pane as LeafPane).tabs[0]!.descriptor)).toBe('c1');
  });

  it('splitting top/bottom makes a column split', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'bottom' });
    const split = store().root as SplitPane;
    expect(split.direction).toBe('column');
  });

  it('a third pane split on the SAME axis joins the existing split rather than nesting', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const split1 = store().root as SplitPane;
    const rightPaneId = split1.children[1]!.pane.id;
    store().setActivePane(rightPaneId);
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'split', edge: 'right' });

    const split2 = store().root as SplitPane;
    expect(split2.type).toBe('split');
    expect(split2.direction).toBe('row');
    expect(split2.children).toHaveLength(3);
    expect(split2.children.map((c) => cid((c.pane as LeafPane).tabs[0]!.descriptor))).toEqual([
      'c1',
      'c2',
      'c3',
    ]);
  });

  it('the lone tab of the only pane dragged onto its own edge splits it, leaving an empty pane beside', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    const leaf = rootLeaf();
    store().splitWithTab(leaf.id, leaf.tabs[0]!.id, leaf.id, 'right');
    const split = store().root as SplitPane;
    expect(split.type).toBe('split');
    expect(split.direction).toBe('row');
    expect((split.children[0]!.pane as LeafPane).tabs).toHaveLength(0);
    expect((split.children[1]!.pane as LeafPane).tabs.map((t) => t.id)).toEqual([leaf.tabs[0]!.id]);
    expect(store().activePaneId).toBe(split.children[1]!.pane.id);
  });

  it('a pane with a lone tab among other panes dragged onto its own edge is still a no-op', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const before = store().root;
    const right = (before as SplitPane).children[1]!.pane as LeafPane;
    store().splitWithTab(right.id, right.tabs[0]!.id, right.id, 'right');
    expect(store().root).toEqual(before);
  });
});

describe('layoutStore — reusing the neighbouring pane', () => {
  it('open-to-the-side reuses an existing pane on that edge instead of splitting again', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const rightId = (store().root as SplitPane).children[1]!.pane.id;
    store().setActivePane((store().root as SplitPane).children[0]!.pane.id);
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'split', edge: 'right' });

    const split = store().root as SplitPane;
    expect(split.children).toHaveLength(2);
    const right = split.children[1]!.pane as LeafPane;
    expect(right.id).toBe(rightId);
    expect(right.tabs.map((t) => cid(t.descriptor))).toEqual(['c3']);
    expect(store().activePaneId).toBe(rightId);
  });

  it("adds a tab beside the neighbour's when its active tab has unsaved edits", () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const right = (store().root as SplitPane).children[1]!.pane as LeafPane;
    setTabDirty(right.tabs[0]!.id, true);
    store().setActivePane((store().root as SplitPane).children[0]!.pane.id);
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'split', edge: 'right' });
    const after = (store().root as SplitPane).children[1]!.pane as LeafPane;
    expect(after.tabs.map((t) => cid(t.descriptor))).toEqual(['c2', 'c3']);
    setTabDirty(right.tabs[0]!.id, false);
  });
});

describe('layoutStore — closePane', () => {
  it('closes a pane with all its tabs, collapsing the split', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const rightId = (store().root as SplitPane).children[1]!.pane.id;
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'tab' });
    store().closePane(rightId);
    const leaf = rootLeaf();
    expect(leaf.tabs.map((t) => cid(t.descriptor))).toEqual(['c1']);
    expect(store().activePaneId).toBe(leaf.id);
  });

  it('leaves the last pane in place, emptied', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().closePane(rootLeaf().id);
    expect(rootLeaf().tabs).toEqual([]);
  });
});

describe('layoutStore — splitActivePane (⌘\\)', () => {
  it('splits a pane holding only ONE tab — unlike splitWithTab, this is not a no-op', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    const leaf = rootLeaf();
    store().splitActivePane(leaf.id, 'right');
    const split = store().root as SplitPane;
    expect(split.type).toBe('split');
    expect(split.children).toHaveLength(2);
    expect(cid((split.children[1]!.pane as LeafPane).tabs[0]!.descriptor)).toBe('c1');
    expect(store().activePaneId).toBe(split.children[1]!.pane.id);
  });

  it('splits a pane with several tabs, moving only the ACTIVE one', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    const leaf = rootLeaf(); // c2 active
    store().splitActivePane(leaf.id, 'right');
    const split = store().root as SplitPane;
    expect((split.children[0]!.pane as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual([
      'c1',
    ]);
    expect((split.children[1]!.pane as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual([
      'c2',
    ]);
  });

  it('an explicit tabId splits THAT tab even when a different one is active — a tab’s own "Open to the side" menu item', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    const leaf = rootLeaf(); // c2 active
    store().splitActivePane(leaf.id, 'right', leaf.tabs[0]!.id); // split c1, not the active c2
    const split = store().root as SplitPane;
    expect((split.children[0]!.pane as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual([
      'c2',
    ]);
    expect((split.children[1]!.pane as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual([
      'c1',
    ]);
  });
});

describe('layoutStore — replacing the active tab', () => {
  it('a plain open puts the new tab where the replaced one was, not at the end', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'tab' });
    const leaf = rootLeaf();
    store().setActiveTab(leaf.id, leaf.tabs[1]!.id); // c2
    store().openTab({ kind: 'chat', chatId: 'c4' });
    expect(rootLeaf().tabs.map((t) => cid(t.descriptor))).toEqual(['c1', 'c4', 'c3']);
  });

  it('closing the active tab activates its neighbour, not always the last tab', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'tab' });
    const leaf = rootLeaf();
    store().setActiveTab(leaf.id, leaf.tabs[0]!.id); // c1
    store().closeTab(leaf.id, leaf.tabs[0]!.id);
    const after = rootLeaf();
    expect(cid(after.tabs.find((t) => t.id === after.activeTabId)!.descriptor)).toBe('c2');
  });
});

describe('layoutStore — moving and reordering', () => {
  it('reorders tabs within a pane', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'tab' });
    const leaf = rootLeaf();
    store().reorderTab(leaf.id, leaf.tabs[0]!.id, 2);
    expect(rootLeaf().tabs.map((t) => cid(t.descriptor))).toEqual(['c2', 'c3', 'c1']);
  });

  it('moves a tab to a different pane and focuses it there', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const split = store().root as SplitPane;
    const leftPane = split.children[0]!.pane as LeafPane;
    const rightPane = split.children[1]!.pane as LeafPane;

    store().moveTab(leftPane.id, leftPane.tabs[0]!.id, rightPane.id, 0);

    // Moving the left pane's only tab away closes the left pane, so the
    // split itself collapses back to a single leaf (spec: "closing a pane's
    // last tab closes the pane").
    const after = store().root;
    expect(after.type).toBe('leaf');
    expect((after as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual(['c1', 'c2']);
  });
});

describe('layoutStore — cycleActiveTab', () => {
  it('steps forward and backward through a pane’s tabs, wrapping at the ends', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c3' }, { placement: 'tab' });
    const leaf = rootLeaf(); // c3 active (last opened)
    expect(leaf.activeTabId).toBe(leaf.tabs[2]!.id);

    store().cycleActiveTab(1); // wraps past the end back to c1
    expect(rootLeaf().activeTabId).toBe(leaf.tabs[0]!.id);

    store().cycleActiveTab(-1); // wraps back to c3
    expect(rootLeaf().activeTabId).toBe(leaf.tabs[2]!.id);
  });

  it('does nothing with fewer than two tabs', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    const before = store().root;
    store().cycleActiveTab(1);
    expect(store().root).toEqual(before);
  });
});

describe('layoutStore — resizing', () => {
  it('resizes adjacent children, clamped to a minimum fraction', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const split = store().root as SplitPane;
    store().resizeSplit(split.id, 0, 0.2);
    const after = store().root as SplitPane;
    expect(after.children[0]!.size).toBeCloseTo(0.7);
    expect(after.children[1]!.size).toBeCloseTo(0.3);

    store().resizeSplit(split.id, 0, 10); // way past the limit
    const clamped = store().root as SplitPane;
    expect(clamped.children[1]!.size).toBeGreaterThanOrEqual(0.12 - 1e-9);
  });
});

describe('layoutStore — persistence', () => {
  it('round-trips through localStorage', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    const loaded = loadLayout();
    expect(loaded.groups).toHaveLength(1);
    expect(loaded.groups[0]!.root).toEqual(store().root);
    expect(loaded.groups[0]!.activePaneId).toBe(store().activePaneId);
    expect(loaded.focusedGroupId).toBe(store().focusedGroupId);
  });

  it('a garbled layout falls back to one fresh empty group, not a crash', () => {
    localStorage.setItem('patch.layout.v2', '{not json');
    const loaded = loadLayout();
    expect(loaded.groups).toHaveLength(1);
    expect(loaded.groups[0]!.root.type).toBe('leaf');
    expect((loaded.groups[0]!.root as LeafPane).tabs).toEqual([]);
  });

  it('migrates a layout saved as a single pane tree into one group', () => {
    const leaf = {
      type: 'leaf',
      id: 'pane-old',
      tabs: [
        { id: 'chat:c9', descriptor: { kind: 'chat', chatId: 'c9' } },
        { id: 'terminal:c9', descriptor: { kind: 'terminal', chatId: 'c9' } },
      ],
      activeTabId: 'terminal:c9',
    };
    localStorage.setItem(
      'patch.layout.v1',
      JSON.stringify({ root: leaf, activePaneId: 'pane-old' }),
    );
    const loaded = loadLayout();
    expect(loaded.groups).toHaveLength(1);
    const g = loaded.groups[0]!;
    expect(g.root).toEqual(leaf);
    expect(g.activePaneId).toBe('pane-old');
    expect(g.chatId).toBe('c9');
    expect(g.size).toBe(1);
  });
});

describe('layoutStore — closeMatching', () => {
  it('closes every tab matching the predicate across panes', () => {
    store().openTab({ kind: 'chat', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'split', edge: 'right' });
    store().closeMatching((d) => d.kind === 'chat' && d.chatId === 'c1');
    const root = store().root;
    expect(root.type).toBe('leaf');
    expect((root as LeafPane).tabs.map((t) => cid(t.descriptor))).toEqual(['c2']);
  });
});

describe('layoutStore — unsaved edits (spec/14 § Opening things)', () => {
  it('a plain open next to a tab with unsaved edits opens a new tab instead of replacing it', () => {
    store().openTab({ kind: 'file', chatId: 'c1', path: '/a.ts' });
    const fileTab = rootLeaf().tabs[0]!;
    setTabDirty(fileTab.id, true);
    store().openTab({ kind: 'chat', chatId: 'c2' });
    const leaf = rootLeaf();
    expect(leaf.tabs).toHaveLength(2);
    expect(leaf.tabs[0]!.id).toBe(fileTab.id);
    setTabDirty(fileTab.id, false);
  });

  it('once the edits are saved a plain open replaces the tab again', () => {
    store().openTab({ kind: 'file', chatId: 'c1', path: '/a.ts' });
    const fileTab = rootLeaf().tabs[0]!;
    setTabDirty(fileTab.id, true);
    setTabDirty(fileTab.id, false);
    store().openTab({ kind: 'chat', chatId: 'c2' });
    expect(rootLeaf().tabs).toHaveLength(1);
  });
});

describe('layoutStore — focusedChatId', () => {
  it('is null with no tabs, and the chat of the focused pane once one is open', () => {
    expect(focusedChatId(store().root, store().activePaneId)).toBeNull();
    store().openTab({ kind: 'chat', chatId: 'a' });
    expect(focusedChatId(store().root, store().activePaneId)).toBe('a');
  });

  it('follows the focused pane, and is null when that pane shows a non-chat tab', () => {
    store().openTab({ kind: 'chat', chatId: 'a' }, { placement: 'tab' });
    store().openTab({ kind: 'chat', chatId: 'b' }, { placement: 'tab' });
    store().splitActivePane(store().activePaneId, 'right');
    const split = store().root as SplitPane;
    const [left, right] = split.children.map((c) => c.pane as LeafPane);
    store().setActivePane(right!.id);
    expect(focusedChatId(store().root, store().activePaneId)).toBe('b');
    store().setActivePane(left!.id);
    expect(focusedChatId(store().root, store().activePaneId)).toBe('a');
    store().openTab({ kind: 'page', page: 'host-files' });
    expect(focusedChatId(store().root, store().activePaneId)).toBeNull();
  });
});

describe('layoutStore — groups (spec/14 § Groups)', () => {
  const groups = (): ReturnType<typeof store>['groups'] => store().groups;
  const focused = (): ReturnType<typeof store>['groups'][number] =>
    groups().find((g) => g.id === store().focusedGroupId)!;
  const tabIds = (g: { root: unknown }): string[] =>
    ((g.root as LeafPane).tabs ?? []).map((t) => t.id);

  it('starts with one empty group', () => {
    expect(groups()).toHaveLength(1);
    expect(focused().chatId).toBeNull();
  });

  it('showChat the first time shows just the chat tab', () => {
    store().showChat('a');
    expect(focused().chatId).toBe('a');
    expect(tabIds(focused())).toEqual(['chat:a']);
  });

  it('switching the focused group to another chat replaces, never adds, a chat tab', () => {
    store().showChat('a');
    store().showChat('b');
    expect(groups()).toHaveLength(1);
    expect(focused().chatId).toBe('b');
    expect(tabIds(focused())).toEqual(['chat:b']);
  });

  it("switching away and back restores that chat's panes and tabs as they were left", () => {
    store().showChat('a');
    store().openTab({ kind: 'terminal', chatId: 'a' }, { placement: 'split', edge: 'right' });
    store().openTab({ kind: 'page', page: 'jobs' }, { placement: 'tab' });
    const before = JSON.stringify(focused().root);
    const activeBefore = focused().activePaneId;
    store().showChat('b');
    expect(tabIds(focused())).toEqual(['chat:b']);
    store().showChat('a');
    expect(JSON.stringify(focused().root)).toBe(before);
    expect(focused().activePaneId).toBe(activeBefore);
    expect(store().root).toBe(focused().root);
  });

  it('a chat already showing in a group focuses that group instead of switching', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    expect(groups().map((g) => g.chatId)).toEqual(['a', 'b']);
    expect(focused().chatId).toBe('b');
    store().showChat('a');
    expect(groups()).toHaveLength(2);
    expect(focused().chatId).toBe('a');
    expect(groups().map((g) => g.chatId)).toEqual(['a', 'b']);
  });

  it('pages open as tabs in the focused group only', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    store().openTab({ kind: 'page', page: 'settings' }, { placement: 'tab' });
    expect(tabIds(groups()[1]!)).toEqual(['chat:b', 'page:settings']);
    expect(tabIds(groups()[0]!)).toEqual(['chat:a']);
  });

  it('groups share the width and a new group splits it', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    store().showChat('c', { newGroup: true });
    expect(groups().map((g) => g.chatId)).toEqual(['a', 'b', 'c']);
    const sum = groups().reduce((n, g) => n + g.size, 0);
    expect(sum).toBeCloseTo(1);
    for (const g of groups()) expect(g.size).toBeCloseTo(1 / 3);
  });

  it('resizeGroups moves the divider but never below the minimum fraction', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    store().resizeGroups(0, 0.1, 0.3);
    expect(groups()[0]!.size).toBeCloseTo(0.6);
    store().resizeGroups(0, 5, 0.3);
    expect(groups()[1]!.size).toBeCloseTo(0.3);
    store().resizeGroups(0, -5, 0.3);
    expect(groups()[0]!.size).toBeCloseTo(0.3);
  });

  it('closing a group gives its width to the others and moves focus', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    store().closeGroup(focused().id);
    expect(groups().map((g) => g.chatId)).toEqual(['a']);
    expect(groups()[0]!.size).toBeCloseTo(1);
    expect(focused().chatId).toBe('a');
  });

  it('closing the last group leaves one empty group', () => {
    store().showChat('a');
    store().closeGroup(focused().id);
    expect(groups()).toHaveLength(1);
    expect(focused().chatId).toBeNull();
    expect(tabIds(focused())).toEqual([]);
  });

  it('acting on a pane in another group focuses that group', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    const first = groups()[0]!;
    store().setActivePane((first.root as LeafPane).id);
    expect(store().focusedGroupId).toBe(first.id);
    expect(store().root).toBe(focused().root);
  });

  it('a seq on an already-showing chat lands on its chat tab', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    store().showChat('a', { seq: 7 });
    expect((groups()[0]!.root as LeafPane).tabs[0]!.pendingSeq).toBe(7);
  });

  it('persists every group and the focus across a reload', () => {
    store().showChat('a');
    store().showChat('b', { newGroup: true });
    store().showChat('c');
    const loaded = loadLayout();
    expect(loaded.groups.map((g) => g.chatId)).toEqual(['a', 'c']);
    expect(loaded.focusedGroupId).toBe(store().focusedGroupId);
    expect(loaded.groups[1]!.layouts['b']).toBeDefined();
  });
});

describe('layoutStore — terminal, files, browser and editor tabs', () => {
  const term = { kind: 'terminal', chatId: 'a' } as const;
  const files = { kind: 'page', page: 'files', chatId: 'a' } as const;
  const browser = { kind: 'browser', chatId: 'a' } as const;

  function split(): SplitPane {
    expect(store().root.type).toBe('split');
    return store().root as SplitPane;
  }

  beforeEach(() => {
    store().openTab({ kind: 'chat', chatId: 'a' });
  });

  it('the terminal opens in a pane along the bottom, about 30% tall', () => {
    store().openTab(term);
    const s = split();
    expect(s.direction).toBe('column');
    expect(s.children[1]!.size).toBeCloseTo(0.3);
    expect((s.children[1]!.pane as LeafPane).tabs[0]!.id).toBe('terminal:a');
  });

  it('files open in a pane on the right, about 36% wide, and browser joins it', () => {
    store().openTab(files);
    const s = split();
    expect(s.direction).toBe('row');
    expect(s.children[1]!.size).toBeCloseTo(0.36);
    store().openTab(browser);
    const right = split().children[1]!.pane as LeafPane;
    expect(right.tabs.map((t) => t.id)).toEqual(['page:files:a', 'browser:a']);
  });

  it('toggle closes the tab when it is already the active one', () => {
    store().toggleTab(term);
    expect(store().findTab(term)).not.toBeNull();
    store().toggleTab(term);
    expect(store().findTab(term)).toBeNull();
    expect(store().root.type).toBe('leaf');
  });

  it('opens where the user last moved it', () => {
    store().openTab(files);
    const chatPane = (split().children[0]!.pane as LeafPane).id;
    const filesPane = (split().children[1]!.pane as LeafPane).id;
    store().moveTab(filesPane, 'page:files:a', chatPane, 1);
    expect(store().root.type).toBe('leaf');
    store().closeTab(chatPane, 'page:files:a');
    store().openTab(files);
    expect((store().root as LeafPane).tabs.map((t) => t.id)).toEqual(['chat:a', 'page:files:a']);
  });

  it('persists where a tool tab was moved', () => {
    store().openTab(term);
    const top = (split().children[0]!.pane as LeafPane).id;
    const bottom = (split().children[1]!.pane as LeafPane).id;
    store().moveTab(bottom, 'terminal:a', top, 1);
    expect(loadLayout().groups[0]!.toolHomes).toEqual({ bottom: top });
  });
});

describe('openTab replaceOnly (back/forward never adds a tab)', () => {
  it('replaces a clean active tab in place', () => {
    store().openTab({ kind: 'page', page: 'jobs' });
    const opened = store().openTab({ kind: 'page', page: 'settings' }, { replaceOnly: true });
    expect(opened).toBe(true);
    expect(rootLeaf().tabs).toHaveLength(1);
  });

  it('refuses rather than adding a tab when the active tab has unsaved edits', () => {
    store().openTab({ kind: 'page', page: 'jobs' });
    const active = rootLeaf().tabs[0]!;
    setTabDirty(active.id, true);
    const opened = store().openTab({ kind: 'page', page: 'settings' }, { replaceOnly: true });
    expect(opened).toBe(false);
    expect(rootLeaf().tabs).toHaveLength(1);
    expect(rootLeaf().activeTabId).toBe(active.id);
    setTabDirty(active.id, false);
  });

  it('still focuses an already-open tab', () => {
    store().openTab({ kind: 'page', page: 'jobs' });
    store().openTab({ kind: 'page', page: 'settings' }, { placement: 'tab' });
    expect(store().openTab({ kind: 'page', page: 'jobs' }, { replaceOnly: true })).toBe(true);
    expect(rootLeaf().tabs).toHaveLength(2);
  });
});

describe('showChat replaceOnly', () => {
  it('a chat reached by Back replaces the page it follows instead of joining it', () => {
    store().openTab({ kind: 'page', page: 'settings' });
    expect(store().showChat('c1', { replaceOnly: true })).toBe(true);
    expect(rootLeaf().tabs.map((t) => t.descriptor.kind)).toEqual(['chat']);
  });

  it('a plain chat open still joins the page', () => {
    store().openTab({ kind: 'page', page: 'settings' });
    store().showChat('c1');
    expect(rootLeaf().tabs).toHaveLength(2);
  });

  it('refuses when the page tab has unsaved edits', () => {
    store().openTab({ kind: 'page', page: 'settings' });
    const t = rootLeaf().tabs[0]!;
    setTabDirty(t.id, true);
    expect(store().showChat('c1', { replaceOnly: true })).toBe(false);
    expect(rootLeaf().tabs).toHaveLength(1);
    setTabDirty(t.id, false);
  });
});

describe('dragging tabs and chats between groups (spec/14 § Groups, § Panes and tabs)', () => {
  const group = (i: number) => store().groups[i]!;
  const paneOf = (g: ReturnType<typeof group>): LeafPane => g.root as LeafPane;

  it('a tab dropped in the gap between groups becomes a new group for the same chat', () => {
    store().showChat('c1');
    store().showChat('c2', { newGroup: true });
    store().focusGroup(group(0).id);
    store().openTab({ kind: 'terminal', chatId: 'c1' }, { placement: 'tab' });
    const pane = paneOf(group(0));
    const term = pane.tabs.find((t) => t.descriptor.kind === 'terminal')!;
    store().moveTabToNewGroup(pane.id, term.id, 1);
    expect(store().groups.map((g) => g.chatId)).toEqual(['c1', 'c1', 'c2']);
    expect(store().groups[1]!.id).toBe(store().focusedGroupId);
    expect(paneOf(group(1)).tabs.map((t) => t.descriptor.kind)).toEqual(['terminal']);
    expect(paneOf(group(0)).tabs.map((t) => t.descriptor.kind)).toEqual(['chat']);
    expect(store().groups.reduce((n, g) => n + g.size, 0)).toBeCloseTo(1);
  });

  it('a tab dropped past the last group makes the last group', () => {
    store().showChat('c1');
    store().openTab({ kind: 'page', page: 'jobs' }, { placement: 'tab' });
    const pane = paneOf(group(0));
    const jobs = pane.tabs.find((t) => t.descriptor.kind === 'page')!;
    store().moveTabToNewGroup(pane.id, jobs.id, 1);
    expect(store().groups).toHaveLength(2);
    expect(paneOf(group(1)).tabs.map((t) => t.id)).toEqual([jobs.id]);
  });

  it('a tab can be dropped into another group showing the same chat, as a tab or a split', () => {
    store().showChat('c1');
    store().openTab({ kind: 'terminal', chatId: 'c1' }, { placement: 'tab' });
    store().openTab({ kind: 'page', page: 'files', chatId: 'c1' }, { placement: 'tab' });
    const src = paneOf(group(0));
    const term = src.tabs.find((t) => t.descriptor.kind === 'terminal')!;
    const files = src.tabs.find((t) => t.descriptor.kind === 'page')!;
    store().showChat('c1', { newGroup: true });
    const target = paneOf(group(1));
    expect(store().moveTabToGroup(src.id, term.id, target.id, 'center')).toBe(true);
    expect(paneOf(group(1)).tabs.map((t) => t.descriptor.kind)).toEqual(['chat', 'terminal']);
    expect(store().focusedGroupId).toBe(group(1).id);
    expect(store().moveTabToGroup(src.id, files.id, target.id, 'right')).toBe(true);
    const root = group(1).root as SplitPane;
    expect(root.type).toBe('split');
    expect(root.direction).toBe('row');
    expect(paneOf(group(0)).tabs.map((t) => t.descriptor.kind)).toEqual(['chat']);
  });

  it('a tab cannot be dropped into a group showing a different chat', () => {
    store().showChat('c1');
    store().openTab({ kind: 'terminal', chatId: 'c1' }, { placement: 'tab' });
    store().showChat('c2', { newGroup: true });
    const src = paneOf(group(0));
    const term = src.tabs.find((t) => t.descriptor.kind === 'terminal')!;
    const before = JSON.stringify(store().groups);
    expect(store().moveTabToGroup(src.id, term.id, paneOf(group(1)).id, 'center')).toBe(false);
    expect(JSON.stringify(store().groups)).toBe(before);
  });

  it('a chat row dropped on a group makes that group show the chat, even if another does', () => {
    store().showChat('c1');
    store().showChat('c2', { newGroup: true });
    const first = group(0).id;
    store().showChat('c2', { groupId: first });
    expect(store().groups.map((g) => g.chatId)).toEqual(['c2', 'c2']);
    expect(store().focusedGroupId).toBe(first);
  });

  it('a chat row dropped in a gap makes a new group at that position', () => {
    store().showChat('c1');
    store().showChat('c2', { newGroup: true });
    store().showChat('c3', { newGroup: true, at: 1 });
    expect(store().groups.map((g) => g.chatId)).toEqual(['c1', 'c3', 'c2']);
    expect(store().groups[1]!.id).toBe(store().focusedGroupId);
  });

  it('a sidebar click on a chat showing in several groups focuses the most recently used', () => {
    store().showChat('c1');
    store().showChat('c1', { newGroup: true });
    store().showChat('c2', { newGroup: true });
    const [a, b, c] = store().groups.map((g) => g.id) as [string, string, string];
    store().focusGroup(a);
    store().focusGroup(c);
    store().focusGroup(b);
    store().focusGroup(c);
    store().showChat('c1');
    expect(store().focusedGroupId).toBe(b);
    store().focusGroup(c);
    store().focusGroup(a);
    store().focusGroup(c);
    store().showChat('c1');
    expect(store().focusedGroupId).toBe(a);
  });
});

describe('job tab kinds', () => {
  const kinds = [
    { kind: 'page', page: 'job', jobId: 'j1' },
    { kind: 'page', page: 'job-runs', jobId: 'j1' },
    { kind: 'page', page: 'job-prompt', jobId: 'j1' },
    { kind: 'page', page: 'sequence', headId: 'j1' },
  ] as const;

  it('are distinct tabs for the same job and are valid when persisted', () => {
    expect(new Set(kinds.map(tabKey)).size).toBe(4);
    for (const d of kinds) expect(isTabDescriptor(d)).toBe(true);
    expect(isTabDescriptor({ kind: 'page', page: 'sequence', jobId: 'j1' })).toBe(false);
    expect(isTabDescriptor({ kind: 'page', page: 'job-runs' })).toBe(false);
  });

  it('opening the same one twice focuses it instead of duplicating it', () => {
    store()._reset();
    store().openTab(kinds[1], { placement: 'tab' });
    store().openTab(kinds[1], { placement: 'tab' });
    store().openTab(kinds[2], { placement: 'tab' });
    expect(rootLeaf().tabs.map((t) => t.id)).toEqual(['page:job-runs:j1', 'page:job-prompt:j1']);
  });
});
