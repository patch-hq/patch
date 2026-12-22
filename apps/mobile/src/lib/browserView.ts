// The phone's live-view link to the host (spec/15 § Browser): keeping one view
// of a chat's tab open, and sending what the user does in it.

import { useBrowserWatch as useViewerWatch, type ViewerViewport } from '@patch/client';
import type { BrowserViewInput } from '@patch/wire';
import { getWs } from '../api/ws';

export type { ViewerViewport };

export const useBrowserWatch = (
  chatId: string,
  enabled: boolean,
  tabId: string | undefined,
  viewport: ViewerViewport | null,
): void => useViewerWatch(getWs, chatId, enabled, tabId, viewport);

/** Send the user's input to a tab of the chat. */
export function sendInput(chatId: string, tabId: string, input: BrowserViewInput): void {
  getWs().safeSend({ type: 'patch.browser_view.input', chatId, tabId, input });
}

export function sendDrive(chatId: string, tabId: string, driver: 'agent' | 'user'): void {
  getWs().safeSend({ type: 'patch.browser_view.drive', chatId, tabId, driver });
}

export function sendDone(chatId: string, handoffId: string, action: 'done' | 'cancel'): void {
  getWs().safeSend({ type: 'patch.browser_handoff.control', chatId, handoffId, action });
}
