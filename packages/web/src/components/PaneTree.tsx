// The main area: the layout tree drawn as nested rows and columns of groups, and the
// mounted tabs those groups show. Zen draws only the focused group.
import { Fragment, memo, type JSX } from 'react';
import type { PatchWs } from '../api/ws.js';
import type { Node } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { GroupView } from './GroupView.js';
import { PaneDivider } from './PaneDivider.js';
import { TabHosts } from './TabHost.js';
import { NavButtons } from './NavButtons.js';

/** A group narrower than this is not squeezed further: its row scrolls sideways. */
export const MIN_GROUP_WIDTH_PX = 360;

const NodeView = memo(function NodeView({ node }: { node: Node }): JSX.Element {
  const resize = useLayoutStore((s) => s.resize);
  if (node.type === 'group') return <GroupView groupId={node.id} />;
  return (
    <div className={`pane-split pane-split-${node.dir}`} data-testid={`pane-split-${node.id}`}>
      {node.children.map((child, i) => (
        <Fragment key={child.node.id}>
          {i > 0 ? (
            <PaneDivider direction={node.dir} onResize={(delta) => resize(node.id, i - 1, delta)} />
          ) : null}
          <div
            className="pane-split-child"
            style={{
              flexGrow: child.size,
              flexBasis: 0,
              minWidth: node.dir === 'row' ? MIN_GROUP_WIDTH_PX : 0,
            }}
          >
            <NodeView node={child.node} />
          </div>
        </Fragment>
      ))}
    </div>
  );
});

/** `navSlot`: no full sidebar shows Back and Forward, so this area does. */
export function PaneTree({ ws, navSlot }: { ws: PatchWs | null; navSlot: boolean }): JSX.Element {
  const root = useLayoutStore((s) => s.root);
  const focusedGroupId = useLayoutStore((s) => s.focusedGroupId);
  const zen = useUiStore((s) => s.zenMode);
  return (
    <div className={`pane-area${navSlot ? ' nav-slot' : ''}`} data-testid="pane-area">
      {zen ? <GroupView groupId={focusedGroupId} /> : <NodeView node={root} />}
      {zen || !navSlot ? null : (
        <div className="nav-fixed">
          <NavButtons />
        </div>
      )}
      <TabHosts ws={ws} />
    </div>
  );
}
