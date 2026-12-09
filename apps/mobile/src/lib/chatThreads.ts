// Linked chats in the Chats tab (spec/04 § Provider switches, § Moving to
// another host). A thread of linked chats is listed once, as its newest chat;
// an earlier one is reached from the divider in the chat that continues it.
// One whose continuation is gone (deleted, or not known on this phone) keeps
// its own row.

interface Linked {
  status: string;
  continuedFrom?: string;
  continuedIn?: string;
}

/** True when a known, live chat continues `row`, so the thread lists that one instead. */
export function isContinued(row: Linked, rows: Readonly<Record<string, Linked>>): boolean {
  const next = row.continuedIn === undefined ? undefined : rows[row.continuedIn];
  return next !== undefined && next.status !== 'deleted' && next.continuedFrom !== undefined;
}
