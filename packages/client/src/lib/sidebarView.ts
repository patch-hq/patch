// The sidebar's single view dropdown (spec/14 § Sidebar §1b): one choice
// between Batch and the list's filter, so picking one option always clears the
// other. Batch is this surface's own start picker (`batchStore`'s `mode`, also
// switched on by a clicked batch check-in notification); the filter is the
// account's list view (`listViewStore`), the same on every surface.

import type { ListFilter } from '@patch/wire';
import type { ChatStateFilter } from './chatStates.js';

export type SidebarView = ListFilter | 'batch';

export const SIDEBAR_VIEW_OPTIONS: ReadonlyArray<{ value: SidebarView; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'unread', label: 'Unread' },
  { value: 'ready', label: 'Ready' },
  { value: 'working', label: 'Working' },
  { value: 'waiting', label: 'Waiting on you' },
  { value: 'failed', label: 'Failed' },
  { value: 'batch', label: 'Batch' },
];

const SIDEBAR_VIEW_LABELS: Record<SidebarView, string> = Object.fromEntries(
  SIDEBAR_VIEW_OPTIONS.map((o) => [o.value, o.label]),
) as Record<SidebarView, string>;

/** The trigger's own text — `All chats` for the default, else the option's label. */
export function sidebarViewTriggerLabel(view: SidebarView): string {
  return view === 'all' ? 'All chats' : SIDEBAR_VIEW_LABELS[view];
}

/** Batch replaces the whole sidebar body, so it wins over the filter left selected from before. */
export function sidebarViewFrom(batchMode: boolean, filter: ListFilter): SidebarView {
  return batchMode ? 'batch' : filter;
}

export interface SidebarViewActions {
  setBatchMode(on: boolean): void;
  setFilter(v: ListFilter): void;
}

/** Apply a chosen dropdown option, keeping Batch and the filter mutually exclusive. */
export function applySidebarView(view: SidebarView, actions: SidebarViewActions): void {
  actions.setBatchMode(view === 'batch');
  actions.setFilter(view === 'batch' ? 'all' : view);
}

/** What a list filter asks of the rows: the Unread queue, or one state. */
export function listFilterParts(filter: ListFilter): {
  attentionOnly: boolean;
  stateFilter: ChatStateFilter;
} {
  if (filter === 'unread') return { attentionOnly: true, stateFilter: 'all' };
  return { attentionOnly: false, stateFilter: filter === 'ready' ? 'done' : filter };
}
