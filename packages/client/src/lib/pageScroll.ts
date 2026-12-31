// Where each artifact's page is scrolled to, so a page that loads again opens where it was
// (spec/14 § Artifacts). What a position says is the page's own business: it is only handed back.

const held = new Map<string, unknown>();

const pageOf = (address: string): string => address.split('?')[0]!;

/** Keeps the position in a message from the page at `address`; anything else it says is ignored. */
export function keepPageScroll(address: string, message: unknown): void {
  const m = message as { type?: unknown; at?: unknown } | null;
  if (m?.type === 'patch:artifact-scroll') held.set(pageOf(address), m.at);
}

/** What to tell the page at `address` once it has loaded; null when it has not been scrolled. */
export function restorePageScroll(
  address: string,
): { type: 'patch:artifact-restore-scroll'; at: unknown } | null {
  const at = held.get(pageOf(address));
  return at === undefined ? null : { type: 'patch:artifact-restore-scroll', at };
}
