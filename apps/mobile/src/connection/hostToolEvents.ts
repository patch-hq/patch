// Owns the per-surface streams of what the user opened on a host: its terminal, and how this phone shows the agent's browser.

import {
  browserClosed,
  browserHandoffRaised,
  hostLost,
  hostReturned,
  type Connection,
} from '@patch/client';
import { useBrowserViewStore } from '../stores/browserViewStore';
import { useTerminalStore } from '../stores/terminalStore';

const views = () => useBrowserViewStore.getState();

export function registerHostToolEvents(conn: Connection): void {
  const terminal = () => useTerminalStore.getState();

  // No exit frame comes down a dead socket: end the shells here so none keeps claiming to be live.
  conn.onLink({
    closed: (info) => info.dropped && terminal().interrupt('Connection lost, reconnecting'),
  });
  // Nor from a host that went away: what is typed at it would go nowhere.
  conn.listen(hostLost, (hostId) =>
    terminal().interrupt('Host offline, waiting for it to return', hostId),
  );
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

  // The agent asking for the user brings the card up by itself; the user's own choice stands after.
  conn.listen(browserHandoffRaised, (chatId) => {
    if (!views().views[chatId]) views().setView(chatId, 'card');
  });
  // Nothing left open: no view to show it in.
  conn.listen(browserClosed, (chatId) => views().setView(chatId, undefined));
}
