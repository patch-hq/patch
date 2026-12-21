// The live view's link to the host (spec/02 § Browser — Hand-off, Watching
// and stopping): keeping one view of a chat's tab open, and sending what the
// user does in it. Shared by the preview, the large view and the bar.

import { useBrowserWatch as useViewerWatch, type ViewerViewport } from '@patch/client';
import type { BrowserViewInput, WireEvent } from '@patch/wire';
import { getActiveWs } from '../api/ws.js';
import { useUiStore } from '../stores/uiStore.js';
import { errorCopy } from '@patch/wire';

export type { ViewerViewport };

/**
 * Send a frame the user is waiting on. Not connected is said out loud: a
 * click that silently went nowhere would look like a broken page.
 */
export function sendBrowser(event: WireEvent): void {
  const ws = getActiveWs();
  try {
    if (!ws) throw new Error('not connected');
    ws.send(event);
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.title('notConnected'), {
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export function sendViewInput(chatId: string, tabId: string, input: BrowserViewInput): void {
  sendBrowser({ type: 'patch.browser_view.input', chatId, tabId, input });
}

/** Pointer moves are many and the next one replaces this one: dropping it offline is fine. */
export function sendViewMove(chatId: string, tabId: string, input: BrowserViewInput): void {
  getActiveWs()?.safeSend({ type: 'patch.browser_view.input', chatId, tabId, input });
}

export function sendDrive(chatId: string, tabId: string, driver: 'agent' | 'user'): void {
  sendBrowser({ type: 'patch.browser_view.drive', chatId, tabId, driver });
}

export const useBrowserWatch = (
  chatId: string,
  enabled: boolean,
  tabId: string | undefined,
  viewport: ViewerViewport | null,
): void => useViewerWatch(getActiveWs, chatId, enabled, tabId, viewport);

/** The person typed an address into a chat's browser view that has no tab: open one they drive. */
export function sendOpen(chatId: string, url: string): void {
  sendBrowser({ type: 'patch.browser_view.open', chatId, url });
}
