// One group: its tab row, then its active tab's content. It subscribes to its own
// group only, so an edit in one group re-renders that group alone.
import { memo, useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { newChatPath } from '../lib/newChat.js';
import { openPath } from '../lib/open.js';
import { activeTab } from '../model/select.js';
import { findGroup, groupsOf } from '../model/tree.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { DropZones } from './DropZones.js';
import { TabSlot } from './TabHost.js';
import { TabRow } from './TabRow.js';

function EmptyGroup(): JSX.Element {
  return (
    <div className="group-empty" data-testid="group-empty">
      <button
        type="button"
        className="btn btn-lg btn-primary"
        data-testid="group-empty-new-chat"
        onClick={() => openPath(newChatPath())}
      >
        <MessageSquarePlus size={16} aria-hidden />
        New chat
      </button>
    </div>
  );
}

export const GroupView = memo(function GroupView({
  groupId,
}: {
  groupId: string;
}): JSX.Element | null {
  const group = useLayoutStore((s) => findGroup(s.root, groupId));
  const focused = useLayoutStore((s) => s.focusedGroupId === groupId);
  const origin = useLayoutStore((s) => groupsOf(s.root)[0]?.id === groupId);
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
  if (!group) return null;
  const active = activeTab(group);
  return (
    <section
      ref={section}
      className={`group-view${focused ? ' group-view-focused' : ''}`}
      data-testid={`group-${groupId}`}
      data-focused={focused}
    >
      {zen ? null : <TabRow group={group} focused={focused} origin={origin} />}
      <div className="group-content" data-testid={`group-content-${groupId}`}>
        {active ? <TabSlot tabId={active.id} /> : <EmptyGroup />}
        <DropZones groupId={groupId} />
      </div>
    </section>
  );
});
