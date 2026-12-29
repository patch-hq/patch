// A group's row of tabs (scrolling sideways rather than squeezing), a + as a small
// tab at the end, and, on the top-right group's row, the New group button.
import { Fragment, useCallback, useState, type JSX, type MouseEvent } from 'react';
import { Columns2, Plus } from 'lucide-react';
import type { Group, Tab, Workspace } from '../model/types.js';
import { heirOf } from '../model/close.js';
import { rowUnits, shownTabs } from '../model/splits.js';
import { groupsOf } from '../model/tree.js';
import { topRightGroup } from '../model/workspace.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { refreshPads } from '../lib/pads.js';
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
  const lone = useLayoutStore((s) => !heirOf(s, workspace));
  const shown = shownTabs(workspace);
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
  const button = (tab: Tab): JSX.Element => {
    const subject = tab === workspace.tabs[0];
    return (
      <TabButton
        key={tab.id}
        tab={tab}
        groupId={group.id}
        active={tab.id === workspace.activeId}
        shown={shown.includes(tab)}
        subject={subject}
        closesGroup={subject && lone}
        onContextMenu={onTabMenu}
      />
    );
  };
  return (
    <div
      className={`tab-row${focused ? ' tab-row-focused' : ''}${origin ? ' tab-row-origin' : ''}`}
      data-testid={`tab-row-${group.id}`}
      {...props}
    >
      <div className="tab-scroll" role="tablist" aria-label="Tabs">
        {rowUnits(workspace).map((unit) => (
          <Fragment key={unit[0]!.id}>
            {marker === workspace.tabs.indexOf(unit[0]!) ? <Marker /> : null}
            {unit.length === 1 ? (
              button(unit[0]!)
            ) : (
              <div className="tab-pair" role="presentation">
                {unit.map(button)}
              </div>
            )}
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
          void refreshPads();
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
