// Writing a shared setting (spec/01 § Settings).
//
// Every write goes to the server, which commits it and answers with the
// committed shared state; hosts pick it up from the snapshot that follows. So
// a write needs the server, not any particular host, and a refusal is the
// server's own sentence.

import type { AccountPreferences, SharedState } from '../../api/rest.js';
import { errorCopy, isFailedVerb } from '@patch/wire';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useUiStore } from '../../stores/uiStore.js';

/** The server's own sentence for a refused change, else the error's. */
export function problemText(err: unknown): string {
  // Read off the error rather than `instanceof ApiError`, so this stays free of
  // the REST module's runtime (tests stand it in).
  const body = (err as { body?: unknown } | null)?.body;
  if (body && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string' && message !== '') return message;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * A refused write: "Save failed"-style title from the copy module (a known verb
 * names it; any other label is a setting, so "Couldn’t save settings") and the
 * server's own sentence, led by the setting's name, as the detail.
 */
function reportShared(what: string, e: unknown): void {
  const problem = problemText(e);
  useUiStore
    .getState()
    .pushError(isFailedVerb(what) ? errorCopy.failed(what) : errorCopy.title('settingsNotSaved'), {
      detail: isFailedVerb(what) ? problem : `${what}: ${problem}`,
    });
}

/** Run one write; settle on the committed state, or say why it was refused. */
export async function writeShared(
  what: string,
  call: () => Promise<SharedState>,
): Promise<boolean> {
  try {
    usePreferencesStore.getState().apply(await call());
    return true;
  } catch (e) {
    reportShared(what, e);
    return false;
  }
}

/**
 * Change shared settings. The answer is the committed settings; the rest of the
 * shared state (version, hosts) follows on the `settings.changed` push.
 */
export async function patchShared(
  what: string,
  patch: Partial<AccountPreferences>,
): Promise<boolean> {
  try {
    await usePreferencesStore.getState().update(patch);
    return true;
  } catch (e) {
    reportShared(what, e);
    return false;
  }
}
