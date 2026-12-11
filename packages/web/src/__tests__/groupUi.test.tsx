import { Profiler, type JSX } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GroupView } from '../components/GroupView.js';
import { PaneTree } from '../components/PaneTree.js';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { TAB_DRAG_TYPE, _setTabDragging } from '../lib/dragState.js';
import { focusedRef } from '../model/select.js';
import { current } from '../model/tab.js';
import { findGroup, groupsOf } from '../model/tree.js';
import type { Layout } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePadsStore } from '../stores/padsStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, group, layout, split } from './layoutFixtures.js';

const openWindow = vi.spyOn(window, 'open');
const store = () => useLayoutStore.getState();
const original = { chat: TAB_KINDS.chat.Content, settings: TAB_KINDS.settings.Content };

beforeEach(() => {
  const Marker = ({ ref: r }: { ref: { kind: string; chatId?: string } }): JSX.Element => (
    <div data-testid={`content-${r.kind}-${r.chatId ?? ''}`} />
  );
  TAB_KINDS.chat.Content = Marker as never;
  TAB_KINDS.settings.Content = Marker as never;
  usePadsStore.setState({ refresh: vi.fn(() => Promise.resolve()) } as never);
  useUiStore.setState({ zenMode: false });
  openWindow.mockReset().mockReturnValue(null);
});
afterEach(() => {
  TAB_KINDS.chat.Content = original.chat;
  TAB_KINDS.settings.Content = original.settings;
});

/** g1 [a*, b] | g2 [c*] — focused g1 */
function two(): Layout {
  const l = layout(
    split('s', 'row', group('g1', [chat('a'), chat('b')]), group('g2', [chat('c')])),
    'g1',
  );
  store().load(l);
  return l;
}

const mount = () => render(<PaneTree ws={null} />);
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

  it('an empty last group offers a New chat button', () => {
    store().load(layout(group('g1', []), 'g1'));
    mount();
    expect(screen.getByTestId('group-empty-new-chat').textContent).toContain('New chat');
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
    act(() => store().moveTab('g1-t0', { groupId: 'g2', index: 0 }));
    expect(mounts.mock.calls.filter(([id]) => id === 'a')).toHaveLength(1);
    expect(
      within(screen.getByTestId('group-content-g2')).getByTestId('content-chat-a'),
    ).toBeTruthy();
  });
});

describe('at scale: 20 groups of 50 tabs', () => {
  function big(): void {
    const groups = Array.from({ length: 20 }, (_, g) =>
      group(
        `g${g}`,
        Array.from({ length: 50 }, (_, i) => chat(`c${g}-${i}`)),
      ),
    );
    store().load(layout(split('row', 'row', ...groups), 'g0'));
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
    act(() => store().navigate('g3-t0', chat('elsewhere')));
    expect(Object.keys(updates)).toEqual(['g3']);
  });
});

describe('TabRow', () => {
  it('activates a tab on click and closes it with × or a middle click', async () => {
    two();
    mount();
    fireEvent.click(tab('g1-t1'));
    expect(store().focusedGroupId).toBe('g1');
    expect(findGroup(store().root, 'g1')!.activeId).toBe('g1-t1');
    fireEvent.click(screen.getByTestId('tab-close-g1-t1'));
    expect(findGroup(store().root, 'g1')!.tabs).toHaveLength(1);
    fireEvent(tab('g1-t0'), new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(groupsOf(store().root).map((g) => g.id)).toEqual(['g2']);
  });

  it('a chat tab’s right-click menu: Rename, Open in new window, Close tab, Close other tabs', () => {
    two();
    mount();
    fireEvent.contextMenu(tab('g1-t0'));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Rename',
      'Open in new window',
      'Close tab',
      'Close other tabs',
    ]);
    fireEvent.click(screen.getByText('Close other tabs'));
    expect(findGroup(store().root, 'g1')!.tabs.map((t) => current(t))).toEqual([chat('a')]);
  });

  it('a page tab has no Rename; Open in new window opens a window', () => {
    store().load(layout(group('g1', [{ kind: 'settings' }]), 'g1'));
    mount();
    fireEvent.contextMenu(tab('g1-t0'));
    expect(screen.queryByText('Rename')).toBeNull();
    expect(screen.queryByText('Close other tabs')).toBeNull();
    fireEvent.click(screen.getByText('Open in new window'));
    expect(openWindow).toHaveBeenCalledWith(
      '/app/settings?tabWindow=1&sidebar=hidden',
      '_blank',
      'noopener',
    );
  });

  it('the + menu opens a page as a new tab in its own group', () => {
    two();
    mount();
    fireEvent.click(screen.getByTestId('tab-new-g2'));
    expect(store().focusedGroupId).toBe('g2');
    fireEvent.click(screen.getByText('Settings'));
    expect(findGroup(store().root, 'g2')!.tabs.map((t) => current(t))).toEqual([
      chat('c'),
      { kind: 'settings' },
    ]);
  });

  it('a dirty tab shows its dot', () => {
    store().load(layout(group('g1', [{ kind: 'file', chatId: 'a', path: 'x.ts' }]), 'g1'));
    store().setDirty('g1-t0', true);
    mount();
    expect(screen.getByTestId('tab-dirty-g1-t0')).toBeTruthy();
  });

  it('the top bar is one fixed control outside every group’s scrolling row', () => {
    two();
    mount();
    expect(screen.getAllByTestId('nav-history')).toHaveLength(1);
    for (const id of ['g1', 'g2']) {
      expect(within(screen.getByTestId(`tab-row-${id}`)).queryByTestId('nav-history')).toBeNull();
    }
    expect(screen.getByTestId('nav-history').closest('.nav-fixed')).toBeTruthy();
  });
});

describe('dragging a tab', () => {
  it('shows an insertion marker in the row and drops at the gap under the pointer', () => {
    two();
    mount();
    layoutRects('g1');
    const row = screen.getByTestId('tab-row-g1');
    drag(row, 'dragover', { clientX: 130, dataTransfer: dragData('g2-t0') });
    const marks = row.querySelectorAll('.tab-drop-marker');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.previousElementSibling).toBe(tab('g1-t0'));
    dropOn(row, { clientX: 130, dataTransfer: dragData('g2-t0') });
    expect(findGroup(store().root, 'g1')!.tabs.map((t) => current(t))).toEqual([
      chat('a'),
      chat('c'),
      chat('b'),
    ]);
    // g2 emptied and closed, so the split collapsed and g1 was drawn afresh.
    expect(screen.getByTestId('tab-row-g1').querySelector('.tab-drop-marker')).toBeNull();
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
    drag(tab('g1-t1'), 'dragend', {
      clientX: -20,
      clientY: 10,
      dataTransfer: { dropEffect: 'none' },
    });
    expect(openWindow).toHaveBeenCalledWith(
      '/app/chats/b?tabWindow=1&sidebar=hidden',
      '_blank',
      'noopener',
    );
    expect(findGroup(store().root, 'g1')!.tabs).toHaveLength(1);
  });

  it('released over something that took it, nothing leaves', () => {
    two();
    mount();
    drag(tab('g1-t1'), 'dragend', {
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
    expect(screen.queryByTestId('drop-zones-g1')).toBeNull();
    act(() => _setTabDragging(true));
    expect(screen.getByTestId('drop-zones-g1')).toBeTruthy();
    act(() => _setTabDragging(false));
    expect(screen.queryByTestId('drop-zones-g1')).toBeNull();
  });

  function zonesOf(groupId: string): HTMLElement {
    two();
    mount();
    act(() => _setTabDragging(true));
    const zones = screen.getByTestId(`drop-zones-${groupId}`);
    zones.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    return zones;
  }

  it('the outer quarter of a side highlights that side and accepts the drop', () => {
    const zones = zonesOf('g2');
    const at = (clientX: number, clientY: number) =>
      drag(zones, 'dragover', { clientX, clientY, dataTransfer: dragData('g1-t1') });
    expect(at(390, 150)).toBe(false);
    expect(screen.getByTestId('drop-zone-right')).toBeTruthy();
    expect(at(200, 20)).toBe(false);
    expect(screen.getByTestId('drop-zone-top')).toBeTruthy();
  });

  it('the middle accepts nothing', () => {
    const zones = zonesOf('g2');
    const data = dragData('g1-t1');
    expect(drag(zones, 'dragover', { clientX: 200, clientY: 150, dataTransfer: data })).toBe(true);
    expect(screen.queryByTestId(/^drop-zone-/)).toBeNull();
    dropOn(zones, { clientX: 200, clientY: 150, dataTransfer: data });
    expect(groupsOf(store().root)).toHaveLength(2);
  });

  it('dropping on the left edge splits the group, the tab in a group of its own', () => {
    const zones = zonesOf('g2');
    dropOn(zones, { clientX: 5, clientY: 150, dataTransfer: dragData('g1-t1') });
    const groups = groupsOf(store().root);
    expect(groups.map((g) => g.tabs.map((t) => current(t)))).toEqual([
      [chat('a')],
      [chat('b')],
      [chat('c')],
    ]);
    expect(focusedRef(store())).toEqual(chat('b'));
  });
});
