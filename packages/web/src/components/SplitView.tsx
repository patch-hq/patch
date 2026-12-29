// A split tree drawn as nested rows and columns with a divider between neighbours: the
// window's groups, and the panes inside one.
import { Fragment, type JSX } from 'react';
import type { Leaf, Node } from '../model/types.js';
import { MIN_GROUP_WIDTH_PX } from '../lib/responsiveShell.js';
import { PaneDivider } from './PaneDivider.js';

export function SplitView<L extends Leaf>({
  node,
  leaf,
  onResize,
}: {
  node: Node<L>;
  leaf(leaf: L): JSX.Element;
  onResize(splitId: string, index: number, delta: number): void;
}): JSX.Element {
  if (node.type !== 'split') return leaf(node);
  return (
    <div className={`pane-split pane-split-${node.dir}`} data-testid={`pane-split-${node.id}`}>
      {node.children.map((child, i) => (
        <Fragment key={child.node.id}>
          {i > 0 ? (
            <PaneDivider
              direction={node.dir}
              onResize={(delta) => onResize(node.id, i - 1, delta)}
            />
          ) : null}
          <div
            className="pane-split-child"
            style={{
              flexGrow: child.size,
              flexBasis: 0,
              minWidth: node.dir === 'row' ? MIN_GROUP_WIDTH_PX : 0,
            }}
          >
            <SplitView node={child.node} leaf={leaf} onResize={onResize} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}
