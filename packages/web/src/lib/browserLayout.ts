import { sendBrowser } from './browserView.js';
import { findTab } from '../model/select.js';
import { useBrowserHandoffStore } from '@patch/client';
import { useBrowserViewStore } from '../stores/browserViewStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { openRef } from './open.js';

/**
 * Dismiss the chat's browser outright: cancel any hand-off waiting on the user,
 * close the chat's tabs on the host, and drop every view of it here — including
 * a stale one whose tab the host no longer has.
 */
export function dismissBrowser(chatId: string): void {
  const store = useBrowserHandoffStore.getState();
  const handoff = store.handoffs[chatId];
  if (handoff) {
    sendBrowser({
      type: 'patch.browser_handoff.control',
      chatId,
      handoffId: handoff.handoffId,
      action: 'cancel',
    });
  }
  sendBrowser({ type: 'patch.browser_view.stop', chatId });
  const layout = useLayoutStore.getState();
  const open = findTab(layout, { kind: 'browser', chatId });
  if (open) layout.closeTab(open.id);
  store.dismiss(chatId);
  useBrowserViewStore.getState().setView(chatId, undefined);
}

/** From the mini preview, or a card that offers the browser, to the full browser tab: the tab replaces the preview. */
export function expandBrowser(chatId: string): void {
  useBrowserViewStore.getState().setView(chatId, undefined);
  openRef({ kind: 'browser', chatId }, 'add');
}
