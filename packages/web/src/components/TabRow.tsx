// A group's row of tabs (scrolling sideways rather than squeezing), a + as a small
// tab at the end, and, on the top-right group's row, the New group button.
import { Fragment, useCallback, useState, type JSX, type MouseEvent } from 'react';
import { Columns2, Plus } from 'lucide-react';
import type { Group, Tab, Workspace } from '../model/types.js';
import { groupsOf } from '../model/tree.js';
import { topRightGroup } from '../model/workspace.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePadsStore } from '../stores/padsStore.js';
import { ContextMenu, useContextMenu } from './ContextMenu.js';
import { TabButton } from './TabButton.js';
import { tabMenuItems, useNewTabItems } from './tabMenus.js';
import { useRowDrop } from './useTabDrag.js';

const Marker = (): JSX.Element => <span className="tab-drop-marker" aria-hidden />;

export function TabRow({
  group,
  workspace,
  focused,
}: {
  group: Group;
  workspace: Workspace;
  focused: boolean;
}): JSX.Element {
  const origin = useLayoutStore((s) => groupsOf(s.root)[0]!.id === group.id);
  const last = useLayoutStore((s) => topRightGroup(s.root).id === group.id);
  const { marker, props } = useRowDrop(group.id);
  const tabMenu = useContextMenu();
  const plusMenu = useContextMenu();
  const [menuTab, setMenuTab] = useState<Tab | null>(null);
  const newItems = useNewTabItems(workspace, plusMenu.anchor !== null);
  const { openAt } = tabMenu;
  const onTabMenu = useCallback(
    (e: MouseEvent, tab: Tab) => {
      setMenuTab(tab);
      openAt(e);
    },
    [openAt],
  );
  return (
    <div
      className={`tab-row${focused ? ' tab-row-focused' : ''}${origin ? ' tab-row-origin' : ''}`}
      data-testid={`tab-row-${group.id}`}
      {...props}
    >
      <div className="tab-scroll" role="tablist" aria-label="Tabs">
        {workspace.tabs.map((tab, i) => (
          <Fragment key={tab.id}>
            {marker === i ? <Marker /> : null}
            <TabButton
              tab={tab}
              groupId={group.id}
              active={tab.id === workspace.activeId}
              subject={i === 0}
              onContextMenu={onTabMenu}
            />
          </Fragment>
        ))}
        {marker === workspace.tabs.length ? <Marker /> : null}
      </div>
      <button
        type="button"
        className="tab-plus"
        aria-label="New tab"
        title="New tab"
        data-testid={`tab-new-${group.id}`}
        onClick={(e) => {
          useLayoutStore.getState().focusGroup(group.id);
          void usePadsStore.getState().refresh();
          plusMenu.openAt(e);
        }}
      >
        <Plus size={16} aria-hidden />
      </button>
      <ContextMenu
        anchor={plusMenu.anchor}
        items={newItems}
        onClose={plusMenu.close}
        label="New tab"
        testId={`tab-new-menu-${group.id}`}
        searchPlaceholder="Open…"
      />
      <ContextMenu
        anchor={tabMenu.anchor}
        items={menuTab ? tabMenuItems(menuTab, workspace) : []}
        onClose={() => {
          tabMenu.close();
          setMenuTab(null);
        }}
        label="Tab actions"
        testId={`tab-menu-${group.id}`}
      />
      {last ? (
        <button
          type="button"
          className="new-group-btn"
          data-testid="new-group"
          aria-label="New group"
          title="New group"
          onClick={() => useLayoutStore.getState().newGroup()}
        >
          <Columns2 size={16} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
