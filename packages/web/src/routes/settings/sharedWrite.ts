// Writing a shared setting (spec/01 § Settings).
//
// Every write goes to the server, which commits it and answers with the
// committed shared state; hosts pick it up from the snapshot that follows. So
// a write needs the server, not any particular host, and a refusal is the
// server's own sentence.

import type { AccountPreferences, SharedState } from '../../api/rest.js';
import { errorCopy, isFailedVerb, type PromptOverridesPatch } from '@patch/wire';
import { problemsByPrompt } from '../../lib/prompts.js';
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

export type PromptSave =
  | { ok: true }
  | {
      ok: false;
      /** What the server refused, by prompt, to show inline where the text was typed. */
      byId: Map<string, string[]>;
      /** Refusals that name no prompt on the page; shown with the row being saved. */
      rest: string[];
    };

/**
 * Save or delete prompts (a merge by id). The server's `invalid_prompt` refusal comes back by
 * prompt so the page can show each problem under its own text; any other failure is reported
 * like every other settings write.
 */
export async function savePrompts(patch: PromptOverridesPatch): Promise<PromptSave> {
  try {
    await usePreferencesStore.getState().updatePrompts(patch);
    return { ok: true };
  } catch (e) {
    const body = (e as { body?: { error?: unknown } } | null)?.body;
    if (body && typeof body === 'object' && body.error === 'invalid_prompt') {
      return { ok: false, ...problemsByPrompt(problemText(e)) };
    }
    reportShared('prompts', e);
    return { ok: false, byId: new Map(), rest: [problemText(e)] };
  }
}
