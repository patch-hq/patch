// Where a host terminal starts, and its route (spec/15 § Host files and terminal).
//
// The terminal begins in a host's home directory or one of the project folders that host has published
// (spec/04 § Folders). This module decides that list and builds the route.

import { getRandomBytes } from 'expo-crypto';

/**
 * The quick-pick list for a host: its project roots, then its recent folders,
 * each once, in that order. Home is not in it — every screen offers Home on its
 * own, first, because it is the one place that always exists.
 */
export function startFolders(roots: readonly string[], recent: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of [...roots, ...recent]) {
    if (seen.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
}

/**
 * The commands a terminal route is to type. The route carries only a ticket:
 * anything can name a route (a link, a push), and only the app can put a
 * command behind one. A ticket is unguessable, is taken once, and holds for
 * the host and folder it was issued for.
 */
const commands = new Map<string, { hostId: string; folder?: string; command: string }>();

export function takeTerminalCommand(
  ticket: string | undefined,
  hostId: string,
  folder: string | undefined,
): string | undefined {
  const held = ticket === undefined ? undefined : commands.get(ticket);
  if (!held || held.hostId !== hostId || held.folder !== folder) return undefined;
  commands.delete(ticket!);
  return held.command;
}

function ticketFor(hostId: string, folder: string | undefined, command: string): string {
  const ticket = Array.from(getRandomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
  commands.set(ticket, { hostId, folder, command });
  return ticket;
}

export function terminalRoute(hostId: string, folder?: string, command?: string) {
  return {
    pathname: '/hosts/[hostId]/terminal' as const,
    params: {
      hostId,
      ...(folder === undefined ? {} : { folder }),
      ...(command === undefined ? {} : { run: ticketFor(hostId, folder, command) }),
    },
  };
}
