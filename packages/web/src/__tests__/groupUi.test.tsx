import { Profiler, type JSX } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GroupView } from '../components/GroupView.js';
import { PaneTree } from '../components/PaneTree.js';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { TAB_DRAG_TYPE, _setTabDragging } from '../lib/dragState.js';
import { focusedRef } from '../model/select.js';
import { focusedWorkspace } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Layout } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, group, groupRefs, layout, single, split, ws } from './layoutFixtures.js';

const openWindow = vi.spyOn(window, 'open');
const store = () => useLayoutStore.getState();
const original = { chat: TAB_KINDS.chat.Content, settings: TAB_KINDS.settings.Content };

beforeEach(() => {
  const Marker = ({ ref: r }: { ref: { kind: string; chatId?: string } }): JSX.Element => (
    <div data-testid={`content-${r.kind}-${r.chatId ?? ''}`} />
  );
  TAB_KINDS.chat.Content = Marker as never;
  TAB_KINDS.settings.Content = Marker as never;
  useUiStore.setState({ zenMode: false });
  openWindow.mockReset().mockReturnValue(null);
});
afterEach(() => {
  TAB_KINDS.chat.Content = original.chat;
  TAB_KINDS.settings.Content = original.settings;
});

/** g1 shows workspace w1 [a, b] | g2 shows w2 [c] — focused g1; a, c are the subjects */
function two(): Layout {
  const l = layout(
    split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
    'g1',
    ws('w1', [chat('a'), chat('b')]),
    ws('w2', [chat('c')]),
  );
  store().load(l);
  return l;
}

const mount = () => render(<PaneTree ws={null} navSlot={false} />);
const tab = (id: string) => screen.getByTestId(`tab-${id}`);

/** jsdom lays nothing out: give the tabs of a row 100px slots and a zone a 400×300 box. */
function layoutRects(rowId: string): void {
  const tabs = within(screen.getByTestId(`tab-row-${rowId}`)).getAllByRole('tab');
  tabs.forEach((el, i) => {
    el.getBoundingClientRect = () => new DOMRect(i * 100, 0, 100, 36);
  });
}

/** jsdom has no DragEvent: a mouse event of the drag type, carrying a dataTransfer. */
function drag(
  el: Element,
  type: 'dragover' | 'drop' | 'dragend',
  init: { clientX?: number; clientY?: number; dataTransfer: unknown },
): boolean {
  const e = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(e, 'dataTransfer', { value: init.dataTransfer });
  return fireEvent(el, e);
}

const dropOn = (el: Element, init: Parameters<typeof drag>[2]): boolean => drag(el, 'drop', init);

const dragData = (tabId: string) => ({
  types: [TAB_DRAG_TYPE],
  getData: () => JSON.stringify({ tabId }),
  setData: vi.fn(),
});

describe('GroupView', () => {
  it('shows its group’s active tab and focuses the group on pointer down', async () => {
    two();
    mount();
    expect(await screen.findByTestId('content-chat-a')).toBeTruthy();
    expect(screen.queryByTestId('content-chat-b')).toBeNull();
    expect(screen.getByTestId('group-g1').dataset['focused']).toBe('true');
    fireEvent.pointerDown(screen.getByTestId('group-g2'));
    expect(store().focusedGroupId).toBe('g2');
  });

  it('marks focus only by its data attribute: no group has a focused outline class', () => {
    two();
    mount();
    expect(screen.getByTestId('group-g1').className).toBe('group-view');
  });

  it('zen draws the focused group’s content alone, with no tab row', async () => {
    two();
    useUiStore.setState({ zenMode: true });
    mount();
    expect(await screen.findByTestId('content-chat-a')).toBeTruthy();
    expect(screen.queryByTestId('tab-row-g1')).toBeNull();
    expect(screen.queryByTestId('group-g2')).toBeNull();
  });

  it('moving a tab to another group does not remount its content', async () => {
    const mounts = vi.fn();
    TAB_KINDS.chat.Content = (({ ref: r }: { ref: { chatId: string } }) => {
      mounts(r.chatId);
      return <div data-testid={`content-chat-${r.chatId}`} />;
    }) as never;
    two();
    mount();
    await screen.findByTestId('content-chat-a');
    act(() => store().setActive('g1', 'w1-t1'));
    await screen.findByTestId('content-chat-b');
    act(() => store().moveTab('w1-t1', { groupId: 'g2', index: 1 }));
    expect(mounts.mock.calls.filter(([id]) => id === 'b')).toHaveLength(1);
    expect(
      within(screen.getByTestId('group-content-g2')).getByTestId('content-chat-b'),
    ).toBeTruthy();
  });
});

describe('at scale: 20 groups of 50 tabs', () => {
  function big(): void {
    const indexes = Array.from({ length: 20 }, (_, g) => g);
    store().load(
      layout(
        split('row', 'row', ...indexes.map((g) => group(`g${g}`, `w${g}`))),
        'g0',
        ...indexes.map((g) =>
          ws(
            `w${g}`,
            Array.from({ length: 50 }, (_, i) => chat(`c${g}-${i}`)),
          ),
        ),
      ),
    );
  }

  it('mounts only each group’s active tab', async () => {
    big();
    mount();
    await screen.findByTestId('content-chat-c0-0');
    expect(screen.getAllByTestId(/^content-chat-/)).toHaveLength(20);
    expect(screen.getAllByRole('tab')).toHaveLength(1000);
  });

  it('an edit in one group re-renders that group alone', () => {
    big();
    const updates: Record<string, number> = {};
    render(
      <>
        {groupsOf(store().root).map((g) => (
          <Profiler
            key={g.id}
            id={g.id}
            onRender={(id, phase) => {
              if (phase === 'update') updates[id] = (updates[id] ?? 0) + 1;
            }}
          >
            <GroupView groupId={g.id} />
          </Profiler>
        ))}
      </>,
    );
    act(() => store().navigate('w3-t0', chat('elsewhere')));
    expect(Object.keys(updates)).toEqual(['g3']);
  });
});

describe('TabRow', () => {
  it('activates a tab on click and closes it with × or a middle click; closing the subject tab closes the group', async () => {
    two();
    mount();
    fireEvent.click(tab('w1-t1'));
    expect(store().focusedGroupId).toBe('g1');
    expect(focusedWorkspace(store()).activeId).toBe('w1-t1');
    fireEvent.click(screen.getByTestId('tab-close-w1-t1'));
    expect(focusedWorkspace(store()).tabs).toHaveLength(1);
    fireEvent(tab('w1-t0'), new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(groupsOf(store().root).map((g) => g.id)).toEqual(['g2']);
  });

  it('a chat tab’s right-click menu: Rename, the splits, a window, and closing', () => {
    two();
    mount();
    fireEvent.contextMenu(tab('w1-t0'));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Rename',
      'Split right',
      'Split down',
      'Open in new window',
      'Close group',
      'Close other tabs',
    ]);
    fireEvent.click(screen.getByText('Close other tabs'));
    expect(groupRefs()[0]).toEqual([chat('a')]);
  });

  it('the subject tab says Close group and cannot be dragged; another tab says Close tab', () => {
    two();
    mount();
    expect(screen.getByTestId('tab-close-w1-t0').getAttribute('aria-label')).toBe('Close group');
    expect(screen.getByTestId('tab-close-w1-t1').getAttribute('aria-label')).toBe('Close tab');
    expect(tab('w1-t0').getAttribute('draggable')).not.toBe('true');
    expect(tab('w1-t1').getAttribute('draggable')).toBe('true');
    fireEvent.contextMenu(tab('w1-t1'));
    expect(screen.getByText('Close tab')).toBeTruthy();
  });

  it('a page tab has no Rename; Open in new window opens a window', () => {
    store().load(single([{ kind: 'settings' }]));
    mount();
    fireEvent.contextMenu(tab('w1-t0'));
    expect(screen.queryByText('Rename')).toBeNull();
    expect(screen.queryByText('Close other tabs')).toBeNull();
    fireEvent.click(screen.getByText('Open in new window'));
    expect(openWindow).toHaveBeenCalledWith(
      '/app/settings?tabWindow=1&sidebar=hidden',
      '_blank',
      'noopener',
    );
  });

  it('the + menu adds a page as a tab of its own group’s workspace', () => {
    two();
    mount();
    fireEvent.click(screen.getByTestId('tab-new-g2'));
    expect(store().focusedGroupId).toBe('g2');
    fireEvent.click(screen.getByText('Settings'));
    expect(groupRefs()[1]).toEqual([chat('c'), { kind: 'settings' }]);
  });

  it('a dirty tab shows its dot', () => {
    store().load(single([{ kind: 'job', jobId: 'x' }]));
    store().setDirty('w1-t0', true);
    mount();
    expect(screen.getByTestId('tab-dirty-w1-t0')).toBeTruthy();
  });

  it('New group sits at the far right of the groups area and adds a new-chat group', () => {
    two();
    mount();
    expect(screen.getAllByTestId('new-group')).toHaveLength(1);
    expect(
      within(screen.getByTestId('tab-row-g2')).getByRole('button', { name: 'New group' }),
    ).toBeTruthy();
    expect(screen.getByTestId('new-group').getAttribute('title')).toBe('New group');
    fireEvent.click(screen.getByTestId('new-group'));
    expect(groupsOf(store().root)).toHaveLength(3);
    expect(focusedRef(store())).toMatchObject({ kind: 'newChat' });
  });
});

describe('a split group', () => {
  const joined = () => {
    two();
    mount();
    fireEvent.contextMenu(tab('w1-t1'));
    fireEvent.click(screen.getByText('Split right'));
  };

  it('shows both tabs, joined in the row, with the accent on the focused one', async () => {
    joined();
    expect(await screen.findByTestId('content-chat-a')).toBeTruthy();
    expect(await screen.findByTestId('content-chat-b')).toBeTruthy();
    expect(tab('w1-t0').parentElement).toBe(tab('w1-t1').parentElement);
    expect(tab('w1-t0').parentElement!.className).toBe('tab-pair');
    expect(tab('w1-t0').className).toBe('pane-tab shown');
    expect(tab('w1-t1').className).toBe('pane-tab shown active');
  });

  it('a pointer down in one side focuses it, as one step of Back', () => {
    joined();
    const steps = store().history.entries.length;
    fireEvent.pointerDown(screen.getByTestId('pane-w1-t0'));
    expect(focusedRef(store())).toEqual(chat('a'));
    fireEvent.pointerDown(screen.getByTestId('pane-w2-t0'));
    fireEvent.pointerDown(screen.getByTestId('pane-w1-t1'));
    expect(focusedRef(store())).toEqual(chat('b'));
    expect(store().history.entries).toHaveLength(steps + 3);
  });

  it('focus landing in a pane the layout has already left does not bring its tab back', () => {
    two();
    mount();
    const leaving = screen.getByTestId('pane-w1-t0');
    act(() => {
      store().setActive('g1', 'w1-t1');
      fireEvent.focusIn(leaving);
    });
    expect(focusedRef(store())).toEqual(chat('b'));
  });

  it('closing the first tab leaves the other side, so it says Close tab', () => {
    joined();
    expect(screen.getByTestId('tab-close-w1-t0').getAttribute('aria-label')).toBe('Close tab');
    fireEvent.click(screen.getByTestId('tab-close-w1-t0'));
    expect(groupRefs()).toEqual([[chat('b')], [chat('c')]]);
    expect(screen.getByTestId('tab-close-w1-t1').getAttribute('aria-label')).toBe('Close group');
  });

  it('Move to new group is offered to every tab but the first', () => {
    joined();
    fireEvent.contextMenu(tab('w1-t0'));
    expect(screen.queryByText('Move to new group')).toBeNull();
    fireEvent.contextMenu(tab('w1-t1'));
    fireEvent.click(screen.getByText('Move to new group'));
    expect(groupRefs()).toEqual([[chat('a')], [chat('b')], [chat('c')]]);
  });

  it('Split right on the tab already on screen puts a new chat beside it', () => {
    two();
    mount();
    fireEvent.contextMenu(tab('w1-t0'));
    fireEvent.click(screen.getByText('Split right'));
    expect(groupsOf(store().root)).toHaveLength(2);
    expect(focusedRef(store())).toMatchObject({ kind: 'newChat' });
  });

  it('zen shows the focused side alone', async () => {
    joined();
    act(() => useUiStore.setState({ zenMode: true }));
    expect(await screen.findByTestId('content-chat-b')).toBeTruthy();
    expect(screen.queryByTestId('pane-w1-t0')).toBeNull();
  });

  it('dragging the line between the sides resizes them', () => {
    joined();
    const { id } = store().workspaces['w1']!.splits[0]!;
    act(() => store().resizePanes('w1', id, 0, 0.2));
    const sizes = store().workspaces['w1']!.splits[0]!.children.map((c) => c.size);
    expect(sizes[0]).toBeCloseTo(0.7);
  });
});

describe('dragging a tab', () => {
  it('shows an insertion marker in the row and drops at the gap under the pointer', () => {
    two();
    mount();
    layoutRects('g2');
    const row = screen.getByTestId('tab-row-g2');
    drag(row, 'dragover', { clientX: 130, dataTransfer: dragData('w1-t1') });
    const marks = row.querySelectorAll('.tab-drop-marker');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.previousElementSibling).toBe(tab('w2-t0'));
    dropOn(row, { clientX: 130, dataTransfer: dragData('w1-t1') });
    expect(groupRefs()).toEqual([[chat('a')], [chat('c'), chat('b')]]);
    expect(row.querySelector('.tab-drop-marker')).toBeNull();
  });

  it('ignores a drag that is not a tab', () => {
    two();
    mount();
    const row = screen.getByTestId('tab-row-g1');
    const over = drag(row, 'dragover', { dataTransfer: { types: ['Files'] } });
    expect(over).toBe(true);
    expect(row.querySelector('.tab-drop-marker')).toBeNull();
  });

  it('released outside the window, the tab leaves for a window of its own', () => {
    two();
    mount();
    drag(tab('w1-t1'), 'dragend', {
      clientX: -20,
      clientY: 10,
      dataTransfer: { dropEffect: 'none' },
    });
    expect(openWindow).toHaveBeenCalledWith(
      '/app/chats/b?tabWindow=1&sidebar=hidden',
      '_blank',
      'noopener',
    );
    expect(groupRefs()[0]).toEqual([chat('a')]);
  });

  it('released over something that took it, nothing leaves', () => {
    two();
    mount();
    drag(tab('w1-t1'), 'dragend', {
      clientX: -20,
      clientY: 10,
      dataTransfer: { dropEffect: 'move' },
    });
    expect(openWindow).not.toHaveBeenCalled();
  });
});

describe('DropZones', () => {
  it('are absent until a tab is dragged', () => {
    two();
    mount();
    expect(screen.queryByTestId('drop-zones-w1-t0')).toBeNull();
    act(() => _setTabDragging(true));
    expect(screen.getByTestId('drop-zones-w1-t0')).toBeTruthy();
    act(() => _setTabDragging(false));
    expect(screen.queryByTestId('drop-zones-w1-t0')).toBeNull();
  });

  function zonesOf(tabId: string): HTMLElement {
    two();
    mount();
    act(() => _setTabDragging(true));
    const zones = screen.getByTestId(`drop-zones-${tabId}`);
    zones.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    return zones;
  }

  it('the outer quarter of a side highlights that side and accepts the drop', () => {
    const zones = zonesOf('w2-t0');
    const at = (clientX: number, clientY: number) =>
      drag(zones, 'dragover', { clientX, clientY, dataTransfer: dragData('w1-t1') });
    expect(at(390, 150)).toBe(false);
    expect(screen.getByTestId('drop-zone-right')).toBeTruthy();
    expect(at(200, 20)).toBe(false);
    expect(screen.getByTestId('drop-zone-top')).toBeTruthy();
  });

  it('the middle accepts nothing', () => {
    const zones = zonesOf('w2-t0');
    const data = dragData('w1-t1');
    expect(drag(zones, 'dragover', { clientX: 200, clientY: 150, dataTransfer: data })).toBe(true);
    expect(screen.queryByTestId(/^drop-zone-/)).toBeNull();
    dropOn(zones, { clientX: 200, clientY: 150, dataTransfer: data });
    expect(groupsOf(store().root)).toHaveLength(2);
  });

  it('dropping on the left edge shows the tab on that side of the same group', () => {
    const zones = zonesOf('w2-t0');
    dropOn(zones, { clientX: 5, clientY: 150, dataTransfer: dragData('w1-t1') });
    expect(groupRefs()).toEqual([[chat('a')], [chat('c'), chat('b')]]);
    const panes = screen.getByTestId('group-content-g2').querySelectorAll('.pane-view');
    expect([...panes].map((p) => p.getAttribute('data-tab'))).toEqual(['w1-t1', 'w2-t0']);
    expect(focusedRef(store())).toEqual(chat('b'));
  });
});
