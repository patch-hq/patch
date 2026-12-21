// batchNotifier — spec/14 § Batch mode.
//
// The server decides when to check in and sends the one notification
// (spec/09 § Batch check-in); this file is `showBatch()`, the "take me there" both the sidebar's `Batch` option
// and a clicked notification use.

import { useBatchStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';

/**
 * Put the batch in front of the user. Two moves, because the batch view is
 * not a route — it is the sidebar's own view dropdown set to Batch
 * (`SidebarViewMenu` -> `BatchPanel`), and AppShell renders the sidebar as
 * `{sidebarCollapsed ? null : <Sidebar />}`. So switching the view alone
 * lands on nothing whenever the sidebar is put away, which is both the
 * collapsed desktop column and the narrow-width drawer. Deliberately does NOT
 * touch the router: the chat you were reading stays open beside the batch,
 * which is the whole point of reviewing one.
 */
export function showBatch(): void {
  useUiStore.getState().setSidebarCollapsed(false);
  useBatchStore.getState().setMode('batch');
}
