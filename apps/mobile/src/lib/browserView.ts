// The phone's live-view link to the host (spec/15 § Browser): keeping one view
// of a chat's tab open, and sending what the user does in it.

import { useBrowserWatch as useViewerWatch, type ViewerViewport } from '@patch/client';
import type { BrowserHandoffInput, BrowserViewInput } from '@patch/wire';
import { getWs } from '../api/ws';

export type { ViewerViewport };

export const useBrowserWatch = (
  chatId: string,
  enabled: boolean,
  tabId: string | undefined,
  viewport: ViewerViewport | null,
): void => useViewerWatch(getWs, chatId, enabled, tabId, viewport);

/**
 * Send the user's input to the tab: the any-time path on a host that takes it
 * (`inputVersion` 2), else a hand-off's own input during a hand-off.
 */
export function sendInput(
  chatId: string,
  tabId: string,
  modern: boolean,
  handoffId: string | undefined,
  input: BrowserViewInput,
): void {
  if (modern) {
    getWs().safeSend({ type: 'patch.browser_view.input', chatId, tabId, input });
    return;
  }
  if (!handoffId) return;
  const legacy: BrowserHandoffInput | null =
    input.kind === 'pointer' && input.action === 'click'
      ? { kind: 'pointer', action: 'click', x: input.x, y: input.y }
      : input.kind === 'scroll' || input.kind === 'text'
        ? input
        : input.kind === 'key' && (input.action ?? 'press') === 'press'
          ? { kind: 'key', key: input.key }
          : null;
  if (legacy)
    getWs().safeSend({ type: 'patch.browser_handoff.input', chatId, handoffId, input: legacy });
}

export function sendDrive(chatId: string, tabId: string, driver: 'agent' | 'user'): void {
  getWs().safeSend({ type: 'patch.browser_view.drive', chatId, tabId, driver });
}

export function sendDone(chatId: string, handoffId: string, action: 'done' | 'cancel'): void {
  getWs().safeSend({ type: 'patch.browser_handoff.control', chatId, handoffId, action });
}
