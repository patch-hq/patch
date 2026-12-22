// Where a host terminal starts, and its route (spec/15 § Host files and terminal).
//
// The terminal begins in a host's home directory or one of the project folders that host has published
// (spec/04 § Folders). This module decides that list and builds the route.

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
 * command behind one.
 */
const commands = new Map<string, string>();

export function terminalCommand(ticket: string | undefined): string | undefined {
  return ticket === undefined ? undefined : commands.get(ticket);
}

function ticketFor(command: string): string {
  const ticket = String(commands.size + 1);
  commands.set(ticket, command);
  return ticket;
}

export function terminalRoute(hostId: string, folder?: string, command?: string) {
  return {
    pathname: '/hosts/[hostId]/terminal' as const,
    params: {
      hostId,
      ...(folder === undefined ? {} : { folder }),
      ...(command === undefined ? {} : { run: ticketFor(command) }),
    },
  };
}
