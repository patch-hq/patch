// Owns the agent's browser on the wire: live-only, never a timeline entry. A surface decides how to
// show it, and learns of the two moments that change that from the signals here.

import type { Connection } from '../connection/connection.js';
import { createSignal } from '../connection/signal.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';

/** A hand-off the user has not seen yet is now waiting in this chat. */
export const browserHandoffRaised = createSignal<string>();
/** This chat's browser has nothing left open and no hand-off waiting. */
export const browserClosed = createSignal<string>();

const browser = () => useBrowserHandoffStore.getState();

export function registerBrowserEvents(conn: Connection): void {
  conn.own('patch.browser_view.frame', (event) => browser().applyFrame(event.chatId, event));
  conn.own('patch.browser_view.status', (event) => {
    browser().applyStatus(event);
    if (event.tabs.length === 0 && !event.active && !browser().handoffs[event.chatId])
      browserClosed.emit(event.chatId);
  });
  conn.own('patch.browser_handoff.state', (event) => {
    const isNew =
      event.status === 'waiting' && browser().handoffs[event.chatId]?.handoffId !== event.handoffId;
    browser().applyState(event);
    if (isNew) browserHandoffRaised.emit(event.chatId);
  });
  conn.own('patch.browser_view.form', (event) => browser().applyForm(event));
}
