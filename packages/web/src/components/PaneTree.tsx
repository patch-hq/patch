// The main area: the layout tree drawn as nested rows and columns of groups, and the
// mounted tabs those groups show. Zen draws only the focused group.
import type { JSX } from 'react';
import type { Connection } from '@patch/client';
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
  const zen = useUiStore((s) => s.zenMode);
  return (
    <div className={`pane-area${navSlot ? ' nav-slot' : ''}`} data-testid="pane-area">
      {zen ? (
        <GroupView groupId={focusedGroupId} />
      ) : (
        <SplitView node={root} leaf={(g) => <GroupView groupId={g.id} />} onResize={resize} />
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
