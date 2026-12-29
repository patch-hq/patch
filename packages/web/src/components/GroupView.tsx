// One group: its tab row, then the panes its active tab shows. It subscribes to its own
// group and workspace only, so an edit in one group re-renders that group alone.
import { memo, useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { activeTab } from '../model/select.js';
import { shownPanes, shownTabs } from '../model/splits.js';
import { findGroup } from '../model/tree.js';
import type { Pane, Tab } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { MIN_PANE_WIDTH_PX } from '../lib/responsiveShell.js';
import { RemoteCallBanner } from './RemoteCallBanner.js';
import { DropZones } from './DropZones.js';
import { SplitView } from './SplitView.js';
import { TabSlot } from './TabHost.js';
import { TabRow } from './TabRow.js';

const CHAT_KINDS: ReadonlySet<string> = new Set(['chat', 'newChat']);

/** One tab's content. `focused`: it is the focused group's active tab. */
function PaneView({ tab, focused }: { tab: Tab; focused: boolean }): JSX.Element {
  const el = useRef<HTMLDivElement>(null);
  // A row of groups or panes scrolls sideways; whichever takes focus (a split's new side does not
  // exist until this commit) is brought fully into view.
  useLayoutEffect(() => {
    if (focused) el.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focused]);
  return (
    <div ref={el} className="pane-view" data-testid={`pane-${tab.id}`} data-tab={tab.id}>
      {/* spec/07 § A call can move between devices: a chat tab draws the call
          strip under its own header (ChatRoute / NewChatRoute); every other page
          gets it here, at the top of the content under the tab row. Only the
          focused pane, so a split shows it once. */}
      {focused && !CHAT_KINDS.has(tab.ref.kind) ? <RemoteCallBanner /> : null}
      <TabSlot tabId={tab.id} />
      <DropZones tabId={tab.id} />
    </div>
  );
}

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
  // Native listeners: a tab's content is a portal into this section, so React would bubble its
  // events to wherever the tab is mounted, never through here.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const focus = (e: Event): void => {
      const layout = useLayoutStore.getState();
      const shown = layout.workspaces[findGroup(layout.root, groupId)!.workspaceId]!;
      const pane = (e.target as Element).closest<HTMLElement>('.pane-view')?.dataset['tab'];
      // A pane the layout has already left can still be in the page: its focus is not a choice.
      const side = shownTabs(shown).find((t) => t.id === pane);
      if (side && side.id !== shown.activeId) layout.setActive(groupId, side.id);
      else if (layout.focusedGroupId !== groupId) layout.focusGroup(groupId);
    };
    el.addEventListener('pointerdown', focus, true);
    el.addEventListener('focusin', focus);
    return () => {
      el.removeEventListener('pointerdown', focus, true);
      el.removeEventListener('focusin', focus);
    };
  }, [groupId]);
  if (!group || !workspace) return null;
  const active = activeTab(workspace);
  const pane = ({ id }: Pane): JSX.Element => (
    <PaneView
      tab={workspace.tabs.find((t) => t.id === id)!}
      focused={focused && id === active.id}
    />
  );
  return (
    <section
      ref={section}
      className="group-view"
      data-testid={`group-${groupId}`}
      data-focused={focused}
    >
      {zen ? null : <TabRow group={group} workspace={workspace} focused={focused} />}
      <div className="group-content" data-testid={`group-content-${groupId}`}>
        <SplitView<Pane>
          node={zen ? { type: 'pane', id: active.id } : shownPanes(workspace)}
          leaf={pane}
          across={() => 1}
          columnWidth={MIN_PANE_WIDTH_PX}
          onResize={(splitId, index, delta) =>
            useLayoutStore.getState().resizePanes(workspace.id, splitId, index, delta)
          }
        />
      </div>
    </section>
  );
});
