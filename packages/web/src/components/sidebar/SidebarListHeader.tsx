import type { JSX } from 'react';
import { SidebarViewMenu } from '../SidebarViewMenu.js';
import { ListOptionsMenu } from './ListOptionsMenu.js';

/** Filter on the left, grouping and sort on the right. */
export function SidebarListHeader(): JSX.Element {
  return (
    <div className="sidebar-controls" data-testid="sidebar-controls">
      <SidebarViewMenu />
      <ListOptionsMenu />
    </div>
  );
}
