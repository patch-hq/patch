// Which token this screen uses (spec/16 § Screens). The address a screen is
// opened at can carry a token, and anyone can send someone a link: so a token
// the screen does not already hold is kept only after the person at the screen
// says so. A link alone never sets a screen up or takes one over.
//
// The Patch app opens its display with the token it was first given, while the
// page's own copy is replaced by one bound to this device (spec/10 § Renewal).
// Two tokens for the same screen are therefore normal: the stored one is kept,
// the offered one is dropped, and nobody is asked.

import { deviceIdOf } from './model.js';

/** The token in the page's address (`#token=…`), or null. */
export function tokenInAddress(hash: string): string | null {
  const found = /^#token=(.+)$/.exec(hash);
  return found ? decodeURIComponent(found[1]!) : null;
}

/** Whether the stored token is for the screen the offered one names. A stored token that cannot be read names none. */
function sameScreen(offered: string, stored: string): boolean {
  let held: string;
  try {
    held = deviceIdOf(stored);
  } catch {
    return false;
  }
  return held === deviceIdOf(offered);
}

export async function pairedToken(o: {
  offered: string | null;
  stored: string | null;
  /** Ask the person at the screen; `replacing` is true when a screen is already set up here. */
  confirm(replacing: boolean): Promise<boolean>;
  keep(token: string): void;
}): Promise<string | null> {
  if (o.offered === null || o.offered === o.stored) return o.stored;
  if (o.stored !== null && sameScreen(o.offered, o.stored)) return o.stored;
  if (!(await o.confirm(o.stored !== null))) return o.stored;
  o.keep(o.offered);
  return o.offered;
}
