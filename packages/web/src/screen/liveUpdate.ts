// The display page keeps itself current (spec/16 § Screens). The app shows a
// banner for a newer bundle and waits for the person to reload; a screen has
// nobody at it, so it reloads itself.

import { reloadForCurrentBundle } from '../lib/clientTooOld.js';
import { onServerVersion } from '../lib/liveUpdate.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

/**
 * Reload if a newer bundle has been reported and nothing would be cut short: a call, or what the
 * page says it is `busy` with. Asked on every draw, so a reload that has to wait happens later.
 */
export function reloadIfStale(busy: boolean): void {
  if (useWebUpdateStore.getState().bundle === null) return;
  if (busy || useVoiceStore.getState().call !== null) return;
  reloadForCurrentBundle();
}

/** Ask the server what it serves, for a page with no account socket to be told on (the TV's). */
export async function askServerVersion(): Promise<void> {
  const res = await fetch('/app/version.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`The server did not say its version (${res.status})`);
  onServerVersion(((await res.json()) as { bundle: string }).bundle);
}
