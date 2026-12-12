// One group: its tab row, then its active tab's content. It subscribes to its own
// group and workspace only, so an edit in one group re-renders that group alone.
import { memo, useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { activeTab } from '../model/select.js';
import { findGroup } from '../model/tree.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { DropZones } from './DropZones.js';
import { TabSlot } from './TabHost.js';
import { TabRow } from './TabRow.js';

export const GroupView = memo(function GroupView({
  groupId,
}: {
  groupId: string;
}): JSX.Element | null {
  const group = useLayoutStore((s) => findGroup(s.root, groupId));
  const workspace = useLayoutStore((s) => s.workspaces[group?.workspaceId ?? '']);
  const focused = useLayoutStore((s) => s.focusedGroupId === groupId);
  const zen = useUiStore((s) => s.zenMode);
  const section = useRef<HTMLElement>(null);
  // A row of groups scrolls sideways; whichever takes focus (a split's new group does not exist
  // until this commit) is brought fully into view.
  useLayoutEffect(() => {
    if (focused) section.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focused]);
  // Native listeners: a tab's content is a portal into this section, so React would bubble its
  // events to wherever the tab is mounted, never through here.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const focus = (): void => {
      const layout = useLayoutStore.getState();
      if (layout.focusedGroupId !== groupId) layout.focusGroup(groupId);
    };
    el.addEventListener('pointerdown', focus, true);
    el.addEventListener('focusin', focus);
    return () => {
      el.removeEventListener('pointerdown', focus, true);
      el.removeEventListener('focusin', focus);
    };
  }, [groupId]);
  if (!group || !workspace) return null;
  return (
    <section
      ref={section}
      className="group-view"
      data-testid={`group-${groupId}`}
      data-focused={focused}
    >
      {zen ? null : <TabRow group={group} workspace={workspace} focused={focused} />}
      <div className="group-content" data-testid={`group-content-${groupId}`}>
        <TabSlot tabId={activeTab(workspace).id} />
        <DropZones groupId={groupId} />
      </div>
    </section>
  );
});
