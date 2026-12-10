// A group's row of tabs: the top bar first in the top-left group, the tabs
// (scrolling sideways rather than squeezing), and a + as a small tab at the end.
import { Fragment, useCallback, useState, type JSX, type MouseEvent } from 'react';
import { Plus } from 'lucide-react';
import type { Group, Tab } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePadsStore } from '../stores/padsStore.js';
import { ContextMenu, useContextMenu } from './ContextMenu.js';
import { TabButton } from './TabButton.js';
import { tabMenuItems, useNewTabItems } from './tabMenus.js';
import { TopBar } from './TopBar.js';
import { useRowDrop } from './useTabDrag.js';

const Marker = (): JSX.Element => <span className="tab-drop-marker" aria-hidden />;

export function TabRow({
  group,
  focused,
  origin,
}: {
  group: Group;
  focused: boolean;
  origin: boolean;
}): JSX.Element {
  const { marker, props } = useRowDrop(group.id);
  const tabMenu = useContextMenu();
  const plusMenu = useContextMenu();
  const [menuTab, setMenuTab] = useState<Tab | null>(null);
  const newItems = useNewTabItems(group, plusMenu.anchor !== null);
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
      {origin ? <TopBar /> : null}
      <div className="tab-scroll" role="tablist" aria-label="Tabs">
        {group.tabs.map((tab, i) => (
          <Fragment key={tab.id}>
            {marker === i ? <Marker /> : null}
            <TabButton
              tab={tab}
              groupId={group.id}
              active={tab.id === group.activeId}
              onContextMenu={onTabMenu}
            />
          </Fragment>
        ))}
        {marker === group.tabs.length ? <Marker /> : null}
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
        items={menuTab ? tabMenuItems(menuTab, group) : []}
        onClose={() => {
          tabMenu.close();
          setMenuTab(null);
        }}
        label="Tab actions"
        testId={`tab-menu-${group.id}`}
      />
    </div>
  );
}
