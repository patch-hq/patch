// How the user left each artifact's page, so a page that loads again opens that way (spec/14
// § Artifacts — Keeping the user's place). What a place says is the page's own business: it is only
// handed back.

const held = new Map<string, unknown>();

const pageOf = (address: string): string => address.split('?')[0]!;

/** Keeps the place in a message from the page at `address`; anything else it says is ignored. */
export function keepPagePlace(address: string, message: unknown): void {
  const m = message as { type?: unknown; at?: unknown } | null;
  if (m?.type === 'patch:artifact-scroll') held.set(pageOf(address), m.at);
}

/** What to tell the page at `address` once it has loaded; null when nothing was done on it. */
export function restorePagePlace(
  address: string,
): { type: 'patch:artifact-restore-scroll'; at: unknown } | null {
  const at = held.get(pageOf(address));
  return at === undefined ? null : { type: 'patch:artifact-restore-scroll', at };
}
