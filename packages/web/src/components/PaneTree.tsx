// The main area: the layout tree drawn as nested rows and columns of groups, and the
// mounted tabs those groups show. Zen draws only the focused group.
import type { JSX } from 'react';
import type { Connection } from '@patch/client';
import { MIN_GROUP_WIDTH_PX } from '../lib/responsiveShell.js';
import { shownPanes } from '../model/splits.js';
import { columnsOf } from '../model/tree.js';
import type { Group } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { GroupView } from './GroupView.js';
import { SplitView } from './SplitView.js';
import { TabHosts } from './TabHost.js';
import { NavButtons } from './NavButtons.js';

/** `navSlot`: no full sidebar shows Back and Forward, so this area does. */
export function PaneTree({
  ws,
  navSlot,
}: {
  ws: Connection | null;
  navSlot: boolean;
}): JSX.Element {
  const root = useLayoutStore((s) => s.root);
  const resize = useLayoutStore((s) => s.resize);
  const focusedGroupId = useLayoutStore((s) => s.focusedGroupId);
  const workspaces = useLayoutStore((s) => s.workspaces);
  const zen = useUiStore((s) => s.zenMode);
  /** A split group needs room for each of its sides. */
  const sides = (group: Group): number =>
    columnsOf(shownPanes(workspaces[group.workspaceId]!), () => 1);
  return (
    <div className={`pane-area${navSlot ? ' nav-slot' : ''}`} data-testid="pane-area">
      {zen ? (
        <GroupView groupId={focusedGroupId} />
      ) : (
        <SplitView
          node={root}
          leaf={(g) => <GroupView groupId={g.id} />}
          across={sides}
          columnWidth={MIN_GROUP_WIDTH_PX}
          onResize={resize}
        />
      )}
      {zen || !navSlot ? null : (
        <div className="nav-fixed">
          <NavButtons />
        </div>
      )}
      <TabHosts ws={ws} />
    </div>
  );
}
