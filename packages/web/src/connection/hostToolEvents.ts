// Owns the per-surface streams of what the user opened on a host: its terminal, file search, file edits and the agent's browser.

import type { Connection } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useHostSearchStore } from '../stores/hostSearchStore.js';
import { useTerminalStore } from '../stores/terminalStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { hostLost } from './presenceEvents.js';

const browser = () => useBrowserHandoffStore.getState();

export function registerHostToolEvents(conn: Connection): void {
  const terminal = () => useTerminalStore.getState();

  // No exit frame comes down a dead socket or from a host that went away: end the shells here so none keeps claiming to be live.
  conn.onLink({
    closed: (info) => info.dropped && terminal().interrupt('connection lost, reconnecting'),
  });
  conn.listen(hostLost, (hostId) =>
    terminal().interrupt('machine offline, waiting for it to return', hostId),
  );

  for (const type of [
    'patch.terminal.ready',
    'patch.terminal.output',
    'patch.terminal.command-exit',
    'patch.terminal.exit',
    'patch.terminal.error',
  ] as const)
    conn.own(type, (event) => terminal().ingest(event));

  conn.own('patch.host_search.result', (event) => useHostSearchStore.getState().ingest(event));
  conn.own('patch.host_search.done', (event) => useHostSearchStore.getState().ingest(event));

  // A file in this chat's folder landed a write on disk; the browse panel invalidates its own caches.
  conn.own('patch.file_changed', (event) =>
    useUiStore.getState().recordFileChanged(event.chatId, event.path),
  );

  // The agent's browser: live-only, never a timeline entry.
  conn.own('patch.browser_view.frame', (event) => browser().applyFrame(event.chatId, event));
  conn.own('patch.browser_view.status', (event) => browser().applyStatus(event));
  conn.own('patch.browser_handoff.state', (event) => browser().applyState(event));
  conn.own('patch.browser_view.form', (event) => browser().applyForm(event));
  // The answer to this window's own Copy: only the window the user is in writes the clipboard.
  conn.own('patch.browser_view.clipboard', (event) => {
    if (event.text === '' || !document.hasFocus()) return;
    navigator.clipboard.writeText(event.text).catch((err: unknown) => {
      useUiStore.getState().pushError(errorCopy.failed('copy'), {
        detail: err instanceof Error ? err.message : String(err),
      });
    });
  });
}
