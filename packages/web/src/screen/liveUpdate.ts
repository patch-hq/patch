// The display page keeps itself current (spec/16 § Screens). The app shows a
// banner for a newer bundle and waits for the person to reload; a screen has
// nobody at it, so it reloads itself the moment a newer bundle is reported and
// nothing is in progress — a call, or a call just ending, is never cut short.
// Without this a screen outlives every deploy and an app update, still running
// the old page (one that does not tell the app about its calls).

import { useVoiceStore } from '../stores/voiceStore.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

/** Reload when a newer bundle is staged and no call is open. Returns the stop function. */
export function reloadWhenStale(reload: () => void = () => window.location.reload()): () => void {
  const check = (): void => {
    if (useWebUpdateStore.getState().bundle === null) return;
    if (useVoiceStore.getState().call !== null) return;
    reload();
  };
  const stopUpdate = useWebUpdateStore.subscribe(check);
  const stopVoice = useVoiceStore.subscribe(check);
  check();
  return () => {
    stopUpdate();
    stopVoice();
  };
}
