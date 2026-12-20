// Owns the per-surface streams of what the user opened on a host: its terminal and the agent's browser.

import type { Connection } from '@patch/client';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore';
import { useTerminalStore } from '../stores/terminalStore';
import { hostReturned } from './presenceEvents';

const browser = () => useBrowserHandoffStore.getState();

export function registerHostToolEvents(conn: Connection): void {
  const terminal = () => useTerminalStore.getState();

  // No exit frame comes down a dead socket: end the shells here so none keeps claiming to be live.
  conn.onLink({
    closed: (info) => info.dropped && terminal().interrupt('Connection lost, reconnecting'),
  });
  // A terminal shell outlives a host restart: ask for each again by id.
  conn.listen(hostReturned, (hostId) => terminal().hostBack(hostId));

  // Straight to the terminal's own store, unbatched: a keystroke's echo is what a person watches character by character.
  for (const type of [
    'patch.terminal.ready',
    'patch.terminal.output',
    'patch.terminal.exit',
    'patch.terminal.error',
  ] as const)
    conn.own(type, (event) => terminal().ingest(event));

  conn.own('patch.browser_view.frame', (event) => browser().applyFrame(event.chatId, event));
  conn.own('patch.browser_view.status', (event) => browser().applyStatus(event));
  conn.own('patch.browser_handoff.state', (event) => browser().applyState(event));
  conn.own('patch.browser_view.form', (event) => browser().applyForm(event));
}
